// What any @hetu name that is not an export of the SDK resolves to in a test file: a spelling Windows or the resolver
// reads as the scoped package would reach a node_modules copy of it, so each is refused where it is written
throw new Error('this @hetu name is refused: import the SDK as @hetu/sdk or one of its exports, spelled so')
