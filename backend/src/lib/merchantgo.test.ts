import { describe, it, expect, vi, beforeEach } from 'vitest'

process.env.MERCHANTGO_URL = 'http://mg.test'
process.env.MERCHANTGO_ADMIN_API_KEY = 'k'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const json = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => data })
const input = { orderId: 'o', orderNumber: 'KLI-1', amount: 100, description: 'd', returnUrl: 'r', cancelUrl: 'c' }

beforeEach(() => fetchMock.mockReset())

describe('createGeniusPayPaymentAndWait', () => {
  it('poll jusqu’au checkoutUrl', async () => {
    const { createGeniusPayPaymentAndWait } = await import('./merchantgo')
    fetchMock
      .mockResolvedValueOnce(json({ data: { id: 'i1', state: 'processing', checkoutUrl: null } }))
      .mockResolvedValueOnce(json({ data: { id: 'i1', state: 'processing', checkoutUrl: null } }))
      .mockResolvedValueOnce(json({ data: { id: 'i1', state: 'pending', checkoutUrl: 'https://pay/x', providerRef: 'MTX-1' } }))
    const r = await createGeniusPayPaymentAndWait(input, { intervalMs: 1 })
    expect(r).toEqual({ checkoutUrl: 'https://pay/x', providerRef: 'MTX-1' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('échoue si l’intent est failed', async () => {
    const { createGeniusPayPaymentAndWait } = await import('./merchantgo')
    fetchMock
      .mockResolvedValueOnce(json({ data: { id: 'i1', state: 'processing', checkoutUrl: null } }))
      .mockResolvedValueOnce(json({ data: { id: 'i1', state: 'failed', checkoutUrl: null, errorMessage: 'boom' } }))
    await expect(createGeniusPayPaymentAndWait(input, { intervalMs: 1 })).rejects.toThrow('boom')
  })

  it('expire après timeoutMs', async () => {
    const { createGeniusPayPaymentAndWait } = await import('./merchantgo')
    fetchMock.mockResolvedValue(json({ data: { id: 'i1', state: 'processing', checkoutUrl: null } }))
    await expect(createGeniusPayPaymentAndWait(input, { intervalMs: 1, timeoutMs: 20 })).rejects.toThrow('Délai dépassé')
  })
})
