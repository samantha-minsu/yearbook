const { getDefaultConfig } = require('expo/metro-config');

const upstreamTransformer = require(getDefaultConfig(__dirname).transformer.babelTransformerPath);

module.exports = {
  getCacheKey: upstreamTransformer.getCacheKey,
  transform({ src, filename, ...rest }) {
    if (filename.endsWith('.html')) {
      return upstreamTransformer.transform({
        src: `module.exports = ${JSON.stringify(src)};`,
        filename,
        ...rest,
      });
    }
    return upstreamTransformer.transform({ src, filename, ...rest });
  },
};
