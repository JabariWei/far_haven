// Selkies 2.3: Mutter forwards physical keys, not Xvfb's temporary Unicode
// keymap. Use the GTK/Chromium Unicode sequence for committed IME text.
// Keep ASCII, shortcuts and clipboard transfers on their original paths.
const fs = require('node:fs')
const file = process.argv[2]
let client = fs.readFileSync(file, 'utf8')

function replaceOnce(before, after) {
  if (client.split(before).length !== 2) {
    throw new Error('Selkies input handler changed; verify GNOME input before upgrading')
  }
  client = client.replace(before, after)
}

function sendUnicode(keysym) {
  const code = keysym - 0x1000000
  if (code < 0x100 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return false
  this.send('kd,65507') // Control_L
  this.send('kd,65505') // Shift_L
  this._sendMomentaryKey(117) // u
  this.send('ku,65505')
  this.send('ku,65507')
  for (const digit of code.toString(16)) this._sendMomentaryKey(digit.charCodeAt(0))
  this._sendMomentaryKey(32)
  return true
}

// Let the existing text-diff loop send single characters for both composition
// updates and multi-character commits. Never insert user text into JS source.
replaceOnce('if(!n||!this._sendAsCommit(s))for(let[,e]of s)', 'for(let[,e]of s)')
replaceOnce('_sendMomentaryKey(e){', `_sendMomentaryKey(e){
  if (e >= 0x1000100 && !this._chordModifierHeld() && (${sendUnicode}).call(this,e)) return;
`)
fs.writeFileSync(file, client)
