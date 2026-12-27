// Compiles helper/ into src/helper/player-saver.jar. Needs a JDK: npm run helper
const { execFileSync } = require('child_process'), fs = require('fs'), path = require('path'), root = path.join(__dirname, '..'), out = path.join(root, 'helper', 'out');
fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
execFileSync('javac', ['--release', '8', '-Xlint:-options', '-d', out, path.join(root, 'helper/blockdeck/Saver.java')], { stdio: 'inherit' });
fs.writeFileSync(path.join(out, 'm.txt'), 'Premain-Class: blockdeck.Saver\nCan-Redefine-Classes: false\n');
execFileSync('jar', ['cfm', path.join(root, 'src/helper/player-saver.jar'), path.join(out, 'm.txt'), '-C', out, 'blockdeck'], { stdio: 'inherit' }); fs.rmSync(out, { recursive: true, force: true });
