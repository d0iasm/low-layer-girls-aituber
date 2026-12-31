const RTP_PADDING_FLAG = 0b10_0000;

type TransportArgs = [mode: string, nonce: Buffer, secretKey: Uint8Array];

interface PacketParser {
  decrypt(buffer: Buffer, ...args: TransportArgs): Buffer;
  parsePacket(buffer: Buffer, ...args: [...TransportArgs, userId: string]): Buffer | null;
}

/**
 * Discord sends RTP packets that hold only padding and no audio. @discordjs/voice (0.19.2) does not
 * strip padding that fills the whole payload, so it passes those bytes on to DAVE, which reports
 * "Failed to decrypt a packet". Drop them before that happens.
 */
export function ignorePaddingOnlyPackets(receiver: object): void {
  const parser = receiver as PacketParser;
  const parsePacket = parser.parsePacket;
  parser.parsePacket = function (buffer, mode, nonce, secretKey, userId) {
    if (((buffer[0] ?? 0) & RTP_PADDING_FLAG) !== 0) {
      const payload = parser.decrypt(buffer, mode, nonce, secretKey);
      if ((payload.at(-1) ?? 0) >= payload.length) {
        return null;
      }
    }
    return parsePacket.call(parser, buffer, mode, nonce, secretKey, userId);
  };
}
