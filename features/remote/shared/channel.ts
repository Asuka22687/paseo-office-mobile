// How a relayed session travels over Paseo's connection: every message starts with one of these. TailRemote never sees
// them. The page in the frame and the PC's relay share this file, so no Paseo or Node imports here.
/** To the viewer: who is there; bytes and words of the host; a picture (key, stamp, H.264); sound (stamp, Opus); a ping's answer. */
export const Down = { hello: 0, bytes: 1, words: 2, video: 3, sound: 4, pong: 5 } as const;
/** To the PC: bytes and words for the host, sound on or off, a ping. */
export const Up = { bytes: 0, words: 1, sound: 2, ping: 3 } as const;
