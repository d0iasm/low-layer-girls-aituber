#!/usr/bin/env bash
# Builds and restarts Noa (the noa-bot user service) from the main checkout.
#
# Safe to run from several places at once: only one restart runs at a time, changes that arrive
# while it waits go into the same restart, and whoever finds their version already running is done.
# It waits for a lull in the conversation before it stops the bot.
# When Noa is stopped it does nothing, so that a deploy never brings her back after a person ended her.
#
# Usage: scripts/restart-noa.sh [--now] [--force] [--start]
#   --now    do not wait for a lull or for the time since the last restart
#   --force  restart even when this version is already running
#   --start  start Noa when she is stopped (only when a person asked for it)
set -euo pipefail

UNIT=noa-bot
MIN_INTERVAL=60   # seconds between two restarts
QUIET=10          # seconds without anyone talking
REPLY_QUIET=20    # seconds after Noa started a reply, since its end is not logged
MAX_WAIT=180      # seconds to wait for a lull before restarting anyway
START_TIMEOUT=60

now=0 force=0 start=0
for arg in "$@"; do
  case "$arg" in
    --now) now=1 ;;
    --force) force=1 ;;
    --start) start=1 ;;
    *) sed -n '2,13s/^# \{0,1\}//p' "$0"; exit 2 ;;
  esac
done

# Always the main checkout, also when started from another worktree.
cd "$(dirname "$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)")"
mkdir -p .state
exec 9>.state/restart.lock
if ! flock -n 9; then
  echo "別の再起動が進行中です。終わるのを待ちます。"
  flock 9
fi

started_at() {
  local at
  at=$(systemctl --user show "$UNIT" -p ActiveEnterTimestamp --value)
  if [ -n "$at" ]; then date -d "$at" +%s; else echo 0; fi
}

is_current() {
  systemctl --user is-active --quiet "$UNIT" &&
    [ "$(cat .state/deployed 2>/dev/null)" = "$(git rev-parse HEAD) $(started_at)" ] &&
    [ "$(stat -c %Y .env)" -le "$(started_at)" ]
}

# Prints how many more seconds of quiet are needed; 0 means there is a lull.
seconds_until_lull() {
  journalctl --user -u "$UNIT" -o short-unix --no-pager --since "-2min" |
    awk -v now="$(date +%s)" -v quiet="$QUIET" -v reply="$REPLY_QUIET" '
      # Lines look like: 1798720000.123456 host node[1]: [time] [TAG  ] Name (123) ...
      match($0, /\[(START|END|TEXT|REPLY|SPEAK) *\]/) {
        tag = substr($0, RSTART + 1, RLENGTH - 2); sub(/ +$/, "", tag)
        user = match($0, /\([0-9]+\)/) ? substr($0, RSTART, RLENGTH) : ""
        if (tag == "START") open[user] = $1
        else if (tag == "END") { delete open[user]; if ($0 !~ /peak=0\.00/) talk = $1 }
        else if (tag == "TEXT") talk = $1
        else spoke = $1
      }
      END {
        for (user in open) talk = now
        left = talk + quiet - now
        if (spoke + reply - now > left) left = spoke + reply - now
        print (left > 0 ? int(left) + 1 : 0)
      }'
}

exit_if_stopped() {
  case "$(systemctl --user show "$UNIT" -p ActiveState --value)" in
    inactive | failed)
      [ "$start" = 0 ] || return 0
      echo "ノアは停止中なので、起動しません。人から起動を頼まれたときだけ --start を付けてください。"
      exit 0
      ;;
  esac
}

exit_if_stopped
if [ "$force" = 0 ] && is_current; then
  echo "この版 ($(git log -1 --format='%h %s')) はもう動いています。再起動は不要です。"
  exit 0
fi

if [ "$now" = 0 ] && systemctl --user is-active --quiet "$UNIT"; then
  left=$(($(started_at) + MIN_INTERVAL - $(date +%s)))
  if [ "$left" -gt 0 ]; then
    echo "直前に再起動したばかりなので、${left} 秒待ちます。"
    sleep "$left"
  fi
  deadline=$(($(date +%s) + MAX_WAIT))
  told=0
  while left=$(seconds_until_lull); [ "$left" -gt 0 ]; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "会話が途切れないので、${MAX_WAIT} 秒で待つのをやめて再起動します。"
      break
    fi
    [ "$told" = 1 ] || echo "会話の切れ目を待っています。"
    told=1
    sleep "$((left < 3 ? left : 3))"
  done
fi

# Checked and built only now, so that everything merged while waiting is included.
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "作業フォルダにコミットされていない変更があるので、再起動しません:" >&2
  git status --short --untracked-files=no >&2
  exit 1
fi
commit=$(git rev-parse HEAD)
npm run --silent build
exit_if_stopped # she may have been stopped while this waited

node_path=$(readlink -f "$(command -v node)")
stopped=$(date +%s.%N)
systemctl --user stop "$UNIT" 2>/dev/null || true
systemctl --user reset-failed "$UNIT" 2>/dev/null || true
systemd-run --quiet --user --unit="$UNIT" --working-directory="$PWD" \
  -p Restart=on-failure -p RestartSec=10 "$node_path" dist/index.js
echo "$commit $(started_at)" >.state/deployed

invocation=$(systemctl --user show "$UNIT" -p InvocationID --value)
for _ in $(seq $((START_TIMEOUT * 5))); do
  if journalctl --user _SYSTEMD_INVOCATION_ID="$invocation" -o cat --no-pager | grep -q '\] logged in as '; then
    echo "再起動しました: $(git log -1 --format='%h %s' "$commit")（Discord への接続まで $(echo "$(date +%s.%N) - $stopped" | bc | xargs printf '%.1f') 秒）"
    exit 0
  fi
  systemctl --user is-active --quiet "$UNIT" || break
  sleep 0.2
done
echo "起動を確認できませんでした。直近のログ:" >&2
journalctl --user _SYSTEMD_INVOCATION_ID="$invocation" -o cat --no-pager |
  grep -E '\[(BOT|WARN|ERROR) *\]' | tail -15 >&2
exit 1
