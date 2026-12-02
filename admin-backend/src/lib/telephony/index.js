// Provider selector — the rest of the app talks to THIS, never to a specific
// provider. Switch carriers with TELEPHONY_PROVIDER (mock | smartflo).
import { config } from '../../config.js'
import * as mock from './provider.mock.js'
import * as smartflo from './provider.smartflo.js'
export { applyCallEvent, EVENTS } from './events.js'

export const providerName = config.telephony.provider === 'smartflo' ? 'smartflo' : 'mock'
const provider = providerName === 'smartflo' ? smartflo : mock

export function placeCall(args) { return provider.placeCall(args) }
export function parseWebhook(req) { return provider.parseWebhook(req) }
export function verifySignature(req) { return provider.verifySignature(req) }
