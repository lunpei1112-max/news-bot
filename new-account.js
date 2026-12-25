// 只在自己的電腦執行一次：產生機器人專用帳號
import { generateSeedHex } from '@session.js/keypair'
import { encode } from '@session.js/mnemonic'
import { Session, ready } from '@session.js/client'
await ready
const mnemonic = encode(generateSeedHex())
const session = new Session()
session.setMnemonic(mnemonic)
console.log('機器人 Session ID：', session.getSessionID())
console.log('復原短語（只貼到 GitHub Secrets，不要外流）：', mnemonic)
process.exit(0)
