// The real debug server without the bot, to look at the avatar on the real debug page:
//
//   npx tsc && node scripts/avatar2d/compare/real_server.mjs "$PWD" 8913
//
// compare.mjs serves the files itself, so it does not show a picture that is missing from the
// list of files of src/debugServer.ts (AVATAR_2D_PARTS).
const repo = process.argv[2];
const { startDebugServer } = await import(repo + "/dist/debugServer.js");
const { createDebugLogStore } = await import(repo + "/dist/debugLog.js");
const { createAvatarFeed } = await import(repo + "/dist/avatarFeed.js");
const feed = createAvatarFeed();
const server = await startDebugServer({ store: createDebugLogStore(), port: Number(process.argv[3] || 8913), avatar: { feed, modelPaths: [repo + "/avatar/noa.vrm"] } });
console.log("up", server.url);
