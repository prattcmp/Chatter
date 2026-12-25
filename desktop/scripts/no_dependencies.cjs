/**
 * electron-builder hook (beforeBuild): the app has no dependencies of its
 * own, the page is bundled into www/. Without this electron-builder finds
 * none in desktop/ and packs the whole repository's node_modules instead.
 * `false` says dependencies are taken care of.
 */
exports.default = async () => false
