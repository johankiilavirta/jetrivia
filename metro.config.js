const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const config = getDefaultConfig(__dirname);

// src/engine imports `./x.js` for `.ts` sources (Node ESM style). Metro doesn't
// map `.js` to `.ts`, so strip the extension and let normal resolution find it.
const defaultResolveRequest = config.resolver.resolveRequest;
const engineDir = path.join(__dirname, 'src', 'engine');

config.resolver.resolveRequest = (context, moduleName, platform) => {
  let rewritten = moduleName;
  if (
    moduleName.startsWith('.') &&
    moduleName.endsWith('.js') &&
    context.originModulePath.startsWith(engineDir + path.sep)
  ) {
    rewritten = moduleName.slice(0, -'.js'.length);
  }
  if (defaultResolveRequest) {
    return defaultResolveRequest(context, rewritten, platform);
  }
  return context.resolveRequest(context, rewritten, platform);
};

module.exports = config;
