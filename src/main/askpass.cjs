const net = require('node:net');
const socket = net.createConnection(process.env.WARDEN_ASKPASS_PIPE);
let reply = '';
socket.setEncoding('utf8');
socket.setTimeout(310_000, () => socket.destroy(new Error('Credential request timed out')));
socket.on('connect', () => socket.end(JSON.stringify({
  token: process.env.WARDEN_ASKPASS_TOKEN,
  prompt: process.argv.slice(2).join(' '),
}) + '\n'));
socket.on('data', data => { reply += data; });
socket.on('error', () => { process.exitCode = 1; });
socket.on('end', () => {
  try {
    const { answer } = JSON.parse(reply);
    if (typeof answer !== 'string') throw new Error();
    process.stdout.write(answer + '\n');
  } catch { process.exitCode = 1; }
});
