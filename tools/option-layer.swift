// What every keyboard layout this Mac has types with each key, with and
// without Option, as tab-separated lines: layout, key (as `e.code` names it),
// the key alone, the key with Option. Run it on a Mac with
//
//   swift tools/option-layer.swift > data/option-layer.tsv
//
// It is what `typesSymbol` in public/keys.js and docs/Keys.md rest on: which
// layouts type an ASCII symbol with Option and a key (an Italian Mac's [),
// which type the key's Latin letter (Serbian, Korean), and which type
// nothing or start a dead key. Read it before choosing a key for a shortcut.
//
// It lists every layout macOS ships, not only the ones turned on in System
// Settings, by asking the layout data itself (UCKeyTranslate), so it reads
// no key presses and changes no setting. The key column is the physical key
// on an ANSI keyboard. `DEAD` is a dead key: it types nothing until the next
// key. An empty column is a key that types nothing; what a browser puts in
// `e.key` for such a press has not been checked.
//
// Not a driver: nothing in npm test or CI runs it, and it runs only on macOS.

import Carbon
import Foundation

// e.code -> the Mac's virtual key code, for every key that types a character.
let keys: [(String, UInt16)] = [
  ("KeyA", 0), ("KeyB", 11), ("KeyC", 8), ("KeyD", 2), ("KeyE", 14), ("KeyF", 3), ("KeyG", 5),
  ("KeyH", 4), ("KeyI", 34), ("KeyJ", 38), ("KeyK", 40), ("KeyL", 37), ("KeyM", 46), ("KeyN", 45),
  ("KeyO", 31), ("KeyP", 35), ("KeyQ", 12), ("KeyR", 15), ("KeyS", 1), ("KeyT", 17), ("KeyU", 32),
  ("KeyV", 9), ("KeyW", 13), ("KeyX", 7), ("KeyY", 16), ("KeyZ", 6),
  ("Digit1", 18), ("Digit2", 19), ("Digit3", 20), ("Digit4", 21), ("Digit5", 23), ("Digit6", 22),
  ("Digit7", 26), ("Digit8", 28), ("Digit9", 25), ("Digit0", 29),
  ("Minus", 27), ("Equal", 24), ("BracketLeft", 33), ("BracketRight", 30), ("Backslash", 42),
  ("Semicolon", 41), ("Quote", 39), ("Comma", 43), ("Period", 47), ("Slash", 44), ("Backquote", 50),
]

func translate(_ layout: UnsafePointer<UCKeyboardLayout>, _ code: UInt16, _ modifiers: Int) -> String {
  var dead: UInt32 = 0
  var length = 0
  var chars = [UniChar](repeating: 0, count: 8)
  let status = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), UInt32(modifiers >> 8) & 0xFF,
                              UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysBit),
                              &dead, chars.count, &length, &chars)
  if status != noErr { return "ERROR" }
  if length == 0 && dead != 0 { return "DEAD" }
  return String(utf16CodeUnits: chars, count: length)
}

let only = [kTISPropertyInputSourceType as String: kTISTypeKeyboardLayout as String] as CFDictionary
let sources = TISCreateInputSourceList(only, true).takeRetainedValue() as! [TISInputSource]
for source in sources {
  guard let data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData),
        let name = TISGetInputSourceProperty(source, kTISPropertyLocalizedName) else { continue }
  let layoutData = Unmanaged<CFData>.fromOpaque(data).takeUnretainedValue()
  let layoutName = Unmanaged<CFString>.fromOpaque(name).takeUnretainedValue() as String
  CFDataGetBytePtr(layoutData)!.withMemoryRebound(to: UCKeyboardLayout.self, capacity: 1) { layout in
    for (code, key) in keys {
      print([layoutName, code, translate(layout, key, 0), translate(layout, key, optionKey)].joined(separator: "\t"))
    }
  }
}
