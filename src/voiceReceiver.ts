const RTP_PADDING_FLAG = 0b10_0000;
const RTP_EXTENSION_FLAG = 0b1_0000;
const RTP_EXTENSION_LENGTH_OFFSET = 14;

type TransportArgs = [mode: string, nonce: Buffer, secretKey: Uint8Array];

interface PacketParser {
  decrypt(buffer: Buffer, ...args: TransportArgs): Buffer;
  parsePacket(buffer: Buffer, ...args: [...TransportArgs, userId: string]): Buffer | null;
}

/**
 * Discord sends RTP packets that hold only header extensions and padding, with no audio.
 * @discordjs/voice (0.19.2) still passes the empty remainder on to DAVE, which reports
 * "Failed to decrypt a packet". Drop them before that happens.
 */
export function ignorePaddingOnlyPackets(receiver: object): void {
  const parser = receiver as PacketParser;
  const parsePacket = parser.parsePacket;
  parser.parsePacket = function (buffer, mode, nonce, secretKey, userId) {
    if (((buffer[0] ?? 0) & RTP_PADDING_FLAG) !== 0) {
      const payload = parser.decrypt(buffer, mode, nonce, secretKey);
      // The extension header stays in the clear, but its body is at the start of the payload.
      const extensionBytes =
        ((buffer[0] ?? 0) & RTP_EXTENSION_FLAG) !== 0
          ? buffer.readUInt16BE(RTP_EXTENSION_LENGTH_OFFSET) * 4
          : 0;
      if (extensionBytes + (payload.at(-1) ?? 0) >= payload.length) {
        return null;
      }
    }
    return parsePacket.call(parser, buffer, mode, nonce, secretKey, userId);
  };
}
