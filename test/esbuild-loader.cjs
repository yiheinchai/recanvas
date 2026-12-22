// TypeScript and JSX for the webpack build.
module.exports = function (source) { return require('esbuild').transformSync(source, { loader: 'tsx', jsx: 'automatic', sourcefile: this.resourcePath }).code; };
