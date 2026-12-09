// Protects the server's main thread, which parses, validates and stores a room import: three times the largest real room's export when it was set (a whole flat, 4.2 MB, commit e0362912), so it refuses only a runaway file.
export const ROOM_SCENE_BODY_LIMIT = 12 * 1024 * 1024;
