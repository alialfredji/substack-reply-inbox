const form = document.querySelector('#pair-form');
const tokenInput = document.querySelector('#token');
const portInput = document.querySelector('#port');
const statusText = document.querySelector('#status-text');
const statusDot = document.querySelector('#status-dot');
const unpairButton = document.querySelector('#unpair');
const openButton = document.querySelector('#open-substack');
const message = document.querySelector('#message');

const labels = {
  connected: 'Connected to the local app',
  connecting: 'Connecting to the local app…',
  disconnected: 'Local app unavailable',
  unpaired: 'Not paired',
};

async function send(payload) {
  try { return await chrome.runtime.sendMessage(payload); }
  catch { return { ok: false, error: 'OPERATION_FAILED' }; }
}

function showState(state) {
  const connection = state?.connection ?? 'disconnected';
  statusText.textContent = labels[connection] ?? labels.disconnected;
  statusDot.dataset.state = connection;
  if (Number.isInteger(state?.port)) portInput.value = String(state.port);
  const paired = Boolean(state?.paired);
  unpairButton.hidden = !paired;
  tokenInput.required = !paired;
  tokenInput.placeholder = paired ? 'Paste a new token to re-pair' : 'Paste from the local app';
}

async function refreshState() {
  const result = await send({ type: 'state' });
  if (result?.ok) showState(result);
  else message.textContent = 'Chrome could not read the bridge status.';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  message.textContent = '';
  const token = tokenInput.value.trim();
  const port = Number(portInput.value);
  if (!token) {
    message.textContent = 'Paste the pairing token shown by the local app.';
    return;
  }
  const result = await send({ type: 'pair', token, port });
  tokenInput.value = '';
  if (!result?.ok) {
    message.textContent = result?.error === 'INVALID_REQUEST' ? 'Check the token and port, then try again.' : 'Pairing could not be saved.';
    return;
  }
  showState(result);
  message.textContent = result.connection === 'connected' ? 'Paired and connected.' : 'Pairing saved. Keep the local Node app running while Chrome reconnects.';
});

unpairButton.addEventListener('click', async () => {
  const result = await send({ type: 'unpair' });
  if (result?.ok) {
    showState(result);
    message.textContent = 'Pairing token removed from Chrome.';
  } else {
    message.textContent = 'Chrome could not remove the pairing token.';
  }
});

openButton.addEventListener('click', async () => {
  const result = await send({ type: 'openSubstack' });
  if (!result?.ok) message.textContent = 'Chrome could not open Substack.';
});

void refreshState();
