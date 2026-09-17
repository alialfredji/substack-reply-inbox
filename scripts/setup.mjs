import { existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

const file = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(file)) {
  console.log('Configuration already exists at '+file+'. It was not changed.');
  process.exit(0);
}
const password = randomBytes(24).toString('base64url');
writeFileSync(file, `REPLY_INBOX_PASSWORD=${password}\nREPLY_INBOX_MODE=live\nREPLY_INBOX_COLLECTOR=chrome\nPORT=8780\n# REPLY_INBOX_PUBLIC_ORIGIN=https://tunnel-8780.alfredji.com\n`, {mode:0o600,flag:'wx'});
console.log('Created private configuration: '+resolve(file));
console.log('App passphrase (use on your phone and desktop): '+password);
console.log('Next: npm run demo or npm start. Live mode uses the extension in your existing Chrome; see public/setup.html.');
