const fs = require('fs');
const path = require('path');

const GRAPH_FILE = /brain-map-graph.*\.json/i;

/** Find graph JSON left anywhere under public/, without following directory symlinks. */
function findPublicBrainMapFiles(root) {
  const publicDir = path.join(root, 'public');
  const found = [];
  function walk(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      if (error && error.code === 'ENOENT' && dir === publicDir) return;
      throw error;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (GRAPH_FILE.test(entry.name.normalize('NFKC'))) {
        found.push(path.relative(root, full).split(path.sep).join('/'));
      }
      if (entry.isDirectory()) walk(full);
    }
  }
  walk(publicDir);
  return found.sort();
}

function assertNoPublicBrainMapFiles(root) {
  const found = findPublicBrainMapFiles(root);
  if (found.length > 0) {
    throw new Error(
      'Brain map graph JSON must not be stored under public/: ' + found.join(', ') +
      '. Move local graphs and backups to server-data/brain-map/ and remove leftover public copies. ' +
      'See server-data/brain-map/README.md.'
    );
  }
}

module.exports = { findPublicBrainMapFiles, assertNoPublicBrainMapFiles };

if (require.main === module) {
  try {
    assertNoPublicBrainMapFiles(path.resolve(__dirname, '..'));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
