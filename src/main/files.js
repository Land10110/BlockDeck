'use strict';
const fs = require('fs');
const { inside } = require('./paths');
const { UserError } = require('./servers');
const TEXT = /\.(txt|properties|json5?|ya?ml|toml|cfg|conf|ini|log|md|csv|mcmeta|mcfunction|snbt|js|zs|lang|xml)$/i;
const LIMIT = 1024 * 1024;
module.exports = {
  list(root, rel) {
    return fs.readdirSync(inside(root, rel), { withFileTypes: true }).filter((e) => e.isFile() || e.isDirectory()).map((e) => {
      const st = fs.statSync(inside(root, `${rel || '.'}/${e.name}`));
      return { name: e.name, dir: e.isDirectory(), size: st.size, at: st.mtimeMs, text: e.isFile() && TEXT.test(e.name) && st.size <= LIMIT };
    }).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name));
  },
  read(root, rel) {
    const f = inside(root, rel);
    if (!TEXT.test(f) || fs.statSync(f).size > LIMIT) throw new UserError('That file cannot be edited here.');
    return fs.readFileSync(f, 'utf8');
  },
  write(root, rel, text) {
    const f = inside(root, rel);
    if (!TEXT.test(f)) throw new UserError('That file cannot be edited here.');
    fs.writeFileSync(f, String(text));
  },
};
