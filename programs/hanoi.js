// ハノイの塔: 3 枚の円盤を A から C へ移す手順を出力する
function hanoi(disks, from, to, via, moves) {
  if (disks === 0) {
    return moves;
  }
  hanoi(disks - 1, from, via, to, moves);
  moves.push(`${disks}: ${from} -> ${to}`);
  return hanoi(disks - 1, via, to, from, moves);
}

const moves = hanoi(3, "A", "C", "B", []);
for (const move of moves) {
  console.log(move);
}
console.log(`${moves.length} moves`);
