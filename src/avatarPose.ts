// Poses the AI can ask its avatar to take. A reply names one after the spoken line
// (`はーい。 POSE_RIGHT_UP`); the directive is taken out before the line is spoken, and the pose
// starts on the avatar when the line starts to play.

/** Left and right are the avatar's own, as the AI would say them. */
export const AVATAR_POSES = [
  "RIGHT_UP",
  "LEFT_UP",
  "BOTH_UP",
  "RIGHT_WAVE",
  "LEFT_WAVE",
  "BOTH_WAVE",
  "DOWN",
] as const;

export type AvatarPose = (typeof AVATAR_POSES)[number];

const POSE_PREFIX = "POSE_";

export interface ParsedPoseDirective {
  /** The reply without the directive. */
  reply: string;
  /** The pose asked for, or null when the reply asks for none. */
  pose: AvatarPose | null;
}

/** Takes `POSE_…` out of a reply: `はーい。 POSE_RIGHT_UP` → `はーい。`, pose RIGHT_UP. */
export function parsePoseDirective(reply: string): ParsedPoseDirective {
  const pattern = new RegExp(
    `[\\s\`"'「『]*(?<![A-Za-z0-9_])${POSE_PREFIX}([A-Z_]+)(?![A-Za-z0-9_])[\`"'」』]*`,
    "gi",
  );
  let pose: AvatarPose | null = null;
  let found = false;
  const stripped = reply.replace(pattern, (_match, name: string) => {
    found = true;
    const wanted = name.toUpperCase() as AvatarPose;
    // An unknown pose is still not spoken; the last known one wins.
    if (AVATAR_POSES.includes(wanted)) {
      pose = wanted;
    }
    return " ";
  });
  return found ? { reply: stripped.replace(/\s+/g, " ").trim(), pose } : { reply, pose };
}
