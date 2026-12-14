import Stripe from 'stripe';
import type { DB } from '../db';
import { getSetting, setSetting } from '../routes/settings';

/*
 * Stripe (online invoice payments). An owner pastes the account's secret key in Settings → Payments;
 * it is kept in the settings table on the server and never sent back to a browser. Saving it also
 * creates the webhook in Stripe that tells the CRM when a payment goes through.
 */

/** The parts of the Stripe client the CRM uses (tests swap in a fake). */
export interface StripeLike {
  accounts: { retrieve: (id?: string) => Promise<{ id: string; settings?: { dashboard?: { display_name?: string | null } | null } | null; business_profile?: { name?: string | null } | null; charges_enabled?: boolean }> };
  webhookEndpoints: {
    create: (p: Stripe.WebhookEndpointCreateParams) => Promise<{ id: string; secret?: string }>;
    del: (id: string) => Promise<unknown>;
  };
  checkout: {
    sessions: {
      create: (p: Stripe.Checkout.SessionCreateParams) => Promise<{ id: string; url: string | null }>;
      retrieve: (id: string, p?: Stripe.Checkout.SessionRetrieveParams) => Promise<Stripe.Checkout.Session>;
    };
  };
}

export const stripeFactory = {
  make: (secretKey: string): StripeLike => new Stripe(secretKey, { maxNetworkRetries: 2, timeout: 20_000 }) as unknown as StripeLike,
};

export const WEBHOOK_EVENTS: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
];

export const WEBHOOK_PATH = '/api/public/stripe/webhook';

export function stripeSettings(db: DB) {
  const secretKey = getSetting(db, 'stripeSecretKey');
  return {
    secretKey,
    webhookSecret: getSetting(db, 'stripeWebhookSecret'),
    webhookId: getSetting(db, 'stripeWebhookId'),
    accountName: getSetting(db, 'stripeAccountName') ?? '',
    connectedAt: getSetting(db, 'stripeConnectedAt'),
    live: !!secretKey && /^(sk|rk)_live_/.test(secretKey),
    /** What homeowners can pay with: bank transfer only (the default; $5 most per payment) or bank transfer and cards. */
    methods: (getSetting(db, 'stripeMethods') === 'bank_card' ? 'bank_card' : 'bank') as PayMethods,
  };
}

export type PayMethods = 'bank' | 'bank_card';
export const payByText = (m: PayMethods) => (m === 'bank' ? 'Pay online by bank transfer' : 'Pay online by card or bank transfer');

export function stripeClient(db: DB): StripeLike | null {
  const key = getSetting(db, 'stripeSecretKey');
  return key ? stripeFactory.make(key) : null;
}

export function saveStripeSettings(db: DB, v: { secretKey: string | null; webhookSecret: string | null; webhookId: string | null; accountName: string | null }) {
  setSetting(db, 'stripeSecretKey', v.secretKey);
  setSetting(db, 'stripeWebhookSecret', v.webhookSecret);
  setSetting(db, 'stripeWebhookId', v.webhookId);
  setSetting(db, 'stripeAccountName', v.accountName);
  setSetting(db, 'stripeConnectedAt', v.secretKey ? new Date().toISOString() : null);
}

/** Checks the Stripe-Signature header against the raw body; throws if it isn't from Stripe. */
export function verifyWebhook(raw: Buffer, signature: string, secret: string): Stripe.Event {
  return Stripe.webhooks.constructEvent(raw, signature, secret);
}

/** For tests: a valid Stripe-Signature header for a payload. */
export function testSignature(payload: string, secret: string) {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret });
}
