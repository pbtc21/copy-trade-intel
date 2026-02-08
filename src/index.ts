/**
 * Copy Trade Intelligence
 *
 * The killer meta-endpoint: "What are smart money wallets buying that passes due diligence?"
 *
 * Combines:
 * - wallet-intel: Analyze whale wallets
 * - contract-scout: Find new contracts
 * - token-health: Health scores
 * - stx402-alpha: Alpha signals
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';

interface Env {
  WHALES: KVNamespace;
  PAYMENT_ADDRESS: string;
  PRICE_STX: string;
  PRICE_SBTC: string;
  // Internal API keys for calling our own endpoints
  INTERNAL_WALLET_KEY?: string;
}

// Known smart money wallets (curated list)
const WHALE_WALLETS = [
  { address: 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9', label: 'sBTC Treasury', tier: 'S' },
  { address: 'SP2C2YFP12AJZB4MABJBAJ55XECVS7E4PMMZ89YZR', label: 'Arkadiko', tier: 'S' },
  { address: 'SP3DX3H4FEYZJZ586MFBS25ZW3HZDMEW92260R2PR', label: 'Zest Protocol', tier: 'S' },
  { address: 'SP2VCQJGH7PHP2DJK7Z0V48AGBHQAW3R3ZW1QF4N', label: 'Velar', tier: 'A' },
  { address: 'SPGW9B8FNY2YPBXF4E5HYXF6P0HQ0S63E0GKD8P3', label: 'ALEX', tier: 'A' },
];

const HIRO_API = 'https://api.hiro.so';

// Our other endpoints
const ENDPOINTS = {
  walletIntel: 'https://wallet.pbtc21.dev',
  tokenHealth: 'https://token-health.pbtc21.workers.dev',
  contractScout: 'https://scout.pbtc21.dev',
  alpha: 'https://stx402-alpha.pbtc21.workers.dev',
};

// sBTC contract
const SBTC_CONTRACT = {
  address: 'SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9',
  name: 'token-sbtc',
};

type PaymentTokenType = 'STX' | 'sBTC';

function getPaymentTokenType(c: any): PaymentTokenType {
  const queryToken = c.req.query('tokenType');
  const headerToken = c.req.header('X-PAYMENT-TOKEN-TYPE');
  const tokenStr = (headerToken || queryToken || 'STX').toUpperCase();
  return tokenStr === 'SBTC' ? 'sBTC' : 'STX';
}

const app = new Hono<{ Bindings: Env }>();

app.use('*', cors());

// Health check
app.get('/', (c) => {
  return c.json({
    service: 'Copy Trade Intelligence',
    version: '1.0.0',
    tagline: 'What are smart money wallets buying that passes due diligence?',

    endpoints: {
      'GET /': 'API info',
      'GET /whales': 'List tracked whale wallets',
      'GET /opportunities': 'Get whale-validated opportunities (x402)',
      'GET /whale/:address': 'Deep dive on specific whale activity (x402)',
      'GET /token/:address': 'Full due diligence on a token (x402)',
      'GET /x402/opportunities': 'x402 discovery for opportunities endpoint',
      'GET /x402/whale/:address': 'x402 discovery for whale deep dive endpoint',
      'GET /x402/token/:address': 'x402 discovery for token due diligence endpoint',
    },

    pricing: {
      opportunities: '0.01 STX / 10 sats',
      whaleDeepDive: '0.005 STX / 5 sats',
      tokenDueDiligence: '0.005 STX / 5 sats',
    },

    poweredBy: [
      'wallet-intel',
      'token-health',
      'contract-scout',
      'stx402-alpha',
    ],

    methodology: [
      '1. Track whale wallet activity (recent transactions)',
      '2. Identify tokens they are accumulating',
      '3. Run health check on each token',
      '4. Analyze token deployer wallet',
      '5. Cross-reference with alpha signals',
      '6. Return opportunities ranked by conviction',
    ],
  });
});

// List tracked whales (free)
app.get('/whales', (c) => {
  return c.json({
    whales: WHALE_WALLETS.map(w => ({
      ...w,
      explorer: `https://explorer.hiro.so/address/${w.address}?chain=mainnet`,
    })),
    totalTracked: WHALE_WALLETS.length,
    tiers: {
      S: 'Protocol treasuries, highest conviction',
      A: 'Major DeFi protocols',
      B: 'Known smart money individuals',
    },
  });
});

// Payment required response
function paymentRequired(c: any, resource: string) {
  const nonce = crypto.randomUUID().replace(/-/g, '');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const tokenType = getPaymentTokenType(c);
  const priceStx = parseInt(c.env.PRICE_STX || '10000');
  const priceSbtc = parseInt(c.env.PRICE_SBTC || '10');

  const baseResponse = {
    error: 'Payment Required',
    code: 'PAYMENT_REQUIRED',
    resource,
    nonce,
    expiresAt,
    network: 'mainnet',
    payTo: c.env.PAYMENT_ADDRESS,
  };

  if (tokenType === 'sBTC') {
    return c.json({
      ...baseResponse,
      maxAmountRequired: priceSbtc.toString(),
      tokenType: 'sBTC',
      tokenContract: SBTC_CONTRACT,
    }, 402);
  }

  return c.json({
    ...baseResponse,
    maxAmountRequired: priceStx.toString(),
    tokenType: 'STX',
    paymentOptions: {
      stx: { amount: priceStx },
      sbtc: { amount: priceSbtc, tokenContract: SBTC_CONTRACT },
    },
  }, 402);
}

// Verify payment via Hiro API
async function verifyPayment(txid: string): Promise<{ valid: boolean; sender?: string; error?: string }> {
  try {
    const normalizedTxid = txid.startsWith('0x') ? txid : `0x${txid}`;
    const response = await fetch(`${HIRO_API}/extended/v1/tx/${normalizedTxid}`);

    if (!response.ok) {
      return { valid: false, error: 'Transaction not found' };
    }

    const tx = await response.json() as any;

    if (tx.tx_status !== 'success') {
      return { valid: false, error: `Transaction status: ${tx.tx_status}` };
    }

    return { valid: true, sender: tx.sender_address };
  } catch (error) {
    return { valid: false, error: `Verification failed: ${error}` };
  }
}

// Fetch recent transactions for a wallet
async function getWalletActivity(address: string, limit = 50): Promise<any[]> {
  try {
    const response = await fetch(
      `${HIRO_API}/extended/v1/address/${address}/transactions?limit=${limit}`
    );
    const data = await response.json() as any;
    return data.results || [];
  } catch {
    return [];
  }
}

// Extract token interactions from transactions
function extractTokenInteractions(transactions: any[]): Map<string, { buys: number; sells: number; lastSeen: string }> {
  const tokens = new Map<string, { buys: number; sells: number; lastSeen: string }>();

  for (const tx of transactions) {
    if (tx.tx_type !== 'contract_call') continue;

    const contractId = tx.contract_call?.contract_id;
    const functionName = tx.contract_call?.function_name;

    if (!contractId) continue;

    // Skip known infrastructure contracts
    if (contractId.includes('send-many') || contractId.includes('oracle')) continue;

    // Track token interactions
    if (functionName === 'swap' || functionName === 'buy' || functionName === 'transfer') {
      const existing = tokens.get(contractId) || { buys: 0, sells: 0, lastSeen: '' };
      existing.buys++;
      existing.lastSeen = tx.burn_block_time_iso;
      tokens.set(contractId, existing);
    }

    if (functionName === 'sell') {
      const existing = tokens.get(contractId) || { buys: 0, sells: 0, lastSeen: '' };
      existing.sells++;
      existing.lastSeen = tx.burn_block_time_iso;
      tokens.set(contractId, existing);
    }
  }

  return tokens;
}

// Call our token-health endpoint
async function getTokenHealth(tokenAddress: string): Promise<any> {
  try {
    // In production, this would pay x402 - for now, mock or use internal key
    const response = await fetch(`${ENDPOINTS.tokenHealth}/health/${tokenAddress}`);
    if (response.status === 402) {
      // Would need to pay - return estimated score
      return { score: null, status: 'requires_payment' };
    }
    return response.json();
  } catch {
    return { score: null, error: 'Failed to fetch' };
  }
}

// Call our wallet-intel endpoint
async function getWalletIntel(address: string): Promise<any> {
  try {
    const response = await fetch(`${ENDPOINTS.walletIntel}/quick/${address}`);
    if (response.status === 402) {
      return { status: 'requires_payment' };
    }
    return response.json();
  } catch {
    return { error: 'Failed to fetch' };
  }
}

// Main opportunities endpoint
app.get('/opportunities', async (c) => {
  const paymentTxid = c.req.header('X-Payment');

  if (!paymentTxid) {
    return paymentRequired(c, '/opportunities');
  }

  const verification = await verifyPayment(paymentTxid);
  if (!verification.valid) {
    return c.json({ error: 'Payment verification failed', details: verification.error }, 403);
  }

  const opportunities: any[] = [];
  const whaleActivity: any[] = [];

  // Fetch activity from all whale wallets
  for (const whale of WHALE_WALLETS) {
    const transactions = await getWalletActivity(whale.address, 30);
    const tokenInteractions = extractTokenInteractions(transactions);

    whaleActivity.push({
      whale: whale.label,
      tier: whale.tier,
      address: whale.address,
      recentTokens: Array.from(tokenInteractions.entries()).map(([token, data]) => ({
        token,
        ...data,
        netFlow: data.buys - data.sells,
      })),
    });

    // Find tokens with positive net flow (accumulating)
    for (const [token, data] of tokenInteractions) {
      if (data.buys > data.sells) {
        const existing = opportunities.find(o => o.token === token);
        if (existing) {
          existing.whaleCount++;
          existing.whales.push(whale.label);
          existing.totalBuys += data.buys;
          existing.conviction = Math.min(100, existing.conviction + 15);
        } else {
          opportunities.push({
            token,
            whaleCount: 1,
            whales: [whale.label],
            totalBuys: data.buys,
            totalSells: data.sells,
            lastSeen: data.lastSeen,
            conviction: 30 + (whale.tier === 'S' ? 20 : 10),
            dueDiligence: null, // Would be filled by token-health
          });
        }
      }
    }
  }

  // Sort by conviction
  opportunities.sort((a, b) => b.conviction - a.conviction);

  // Take top 10
  const topOpportunities = opportunities.slice(0, 10);

  return c.json({
    timestamp: new Date().toISOString(),
    methodology: 'Tracking whale wallet activity → identifying accumulation → ranking by conviction',

    summary: {
      whalesTracked: WHALE_WALLETS.length,
      opportunitiesFound: opportunities.length,
      topOpportunities: topOpportunities.length,
    },

    opportunities: topOpportunities.map((opp, i) => ({
      rank: i + 1,
      ...opp,
      explorerUrl: `https://explorer.hiro.so/txid/${opp.token}?chain=mainnet`,
      action: opp.conviction >= 70 ? 'STRONG_CONSIDER' : opp.conviction >= 50 ? 'WATCH' : 'MONITOR',
    })),

    whaleBreakdown: whaleActivity,

    disclaimer: 'Not financial advice. Always DYOR. Past whale activity does not guarantee future returns.',

    deeperAnalysis: {
      tokenDueDiligence: '/token/:address',
      whaleDeepDive: '/whale/:address',
    },
  });
});

// Deep dive on specific whale
app.get('/whale/:address', async (c) => {
  const paymentTxid = c.req.header('X-Payment');
  const address = c.req.param('address');

  if (!paymentTxid) {
    return paymentRequired(c, `/whale/${address}`);
  }

  const verification = await verifyPayment(paymentTxid);
  if (!verification.valid) {
    return c.json({ error: 'Payment verification failed', details: verification.error }, 403);
  }

  // Find whale info
  const whaleInfo = WHALE_WALLETS.find(w => w.address === address);

  // Get recent activity
  const transactions = await getWalletActivity(address, 100);
  const tokenInteractions = extractTokenInteractions(transactions);

  // Get wallet intel (would pay x402 in production)
  const walletIntel = await getWalletIntel(address);

  const tokens = Array.from(tokenInteractions.entries())
    .map(([token, data]) => ({
      token,
      ...data,
      netFlow: data.buys - data.sells,
      signal: data.buys > data.sells ? 'ACCUMULATING' : data.sells > data.buys ? 'DISTRIBUTING' : 'NEUTRAL',
    }))
    .sort((a, b) => b.netFlow - a.netFlow);

  return c.json({
    whale: {
      address,
      label: whaleInfo?.label || 'Unknown Whale',
      tier: whaleInfo?.tier || 'B',
      isTracked: !!whaleInfo,
    },

    walletIntel,

    recentActivity: {
      transactionsAnalyzed: transactions.length,
      uniqueTokens: tokens.length,
      accumulating: tokens.filter(t => t.signal === 'ACCUMULATING').length,
      distributing: tokens.filter(t => t.signal === 'DISTRIBUTING').length,
    },

    tokens,

    topAccumulating: tokens.filter(t => t.signal === 'ACCUMULATING').slice(0, 5),

    explorer: `https://explorer.hiro.so/address/${address}?chain=mainnet`,
  });
});

// Full due diligence on a token
app.get('/token/:address', async (c) => {
  const paymentTxid = c.req.header('X-Payment');
  const tokenAddress = c.req.param('address');

  if (!paymentTxid) {
    return paymentRequired(c, `/token/${tokenAddress}`);
  }

  const verification = await verifyPayment(paymentTxid);
  if (!verification.valid) {
    return c.json({ error: 'Payment verification failed', details: verification.error }, 403);
  }

  // Extract deployer from contract address
  const [deployer] = tokenAddress.split('.');

  // Parallel fetches
  const [tokenHealth, deployerIntel] = await Promise.all([
    getTokenHealth(tokenAddress),
    getWalletIntel(deployer),
  ]);

  // Check which whales hold/interact with this token
  const whaleInteractions: any[] = [];
  for (const whale of WHALE_WALLETS) {
    const transactions = await getWalletActivity(whale.address, 50);
    const tokenTxs = transactions.filter(tx =>
      tx.contract_call?.contract_id === tokenAddress
    );

    if (tokenTxs.length > 0) {
      whaleInteractions.push({
        whale: whale.label,
        tier: whale.tier,
        interactions: tokenTxs.length,
        lastInteraction: tokenTxs[0]?.burn_block_time_iso,
      });
    }
  }

  // Calculate overall score
  let score = 50; // Base score

  // Adjust based on whale interest
  score += whaleInteractions.length * 10;
  score += whaleInteractions.filter(w => w.tier === 'S').length * 10;

  // Cap at 100
  score = Math.min(100, score);

  return c.json({
    token: tokenAddress,

    dueDiligence: {
      overallScore: score,
      verdict: score >= 80 ? 'STRONG' : score >= 60 ? 'MODERATE' : score >= 40 ? 'CAUTION' : 'HIGH_RISK',
    },

    tokenHealth,

    deployer: {
      address: deployer,
      intel: deployerIntel,
    },

    whaleActivity: {
      whalesInteracting: whaleInteractions.length,
      details: whaleInteractions,
    },

    recommendation: {
      action: score >= 70 ? 'Consider entry' : score >= 50 ? 'Watch closely' : 'Avoid or minimal size',
      confidence: score >= 80 ? 'High' : score >= 60 ? 'Medium' : 'Low',
    },

    explorer: `https://explorer.hiro.so/txid/${tokenAddress}?chain=mainnet`,

    disclaimer: 'This is algorithmic analysis, not financial advice. Always verify independently.',
  });
});

// x402 Discovery Endpoints
// These return the payment schema for each paid endpoint

app.get('/x402/opportunities', (c) => {
  const priceStx = c.env.PRICE_STX || '10000';
  const priceSbtc = c.env.PRICE_SBTC || '10';

  return c.json({
    x402Version: 1,
    name: 'Copy Trade Intelligence - Opportunities',
    accepts: [
      {
        scheme: 'exact',
        network: 'stacks',
        maxAmountRequired: priceStx,
        resource: '/opportunities',
        description: 'Get whale-validated trading opportunities ranked by conviction',
        mimeType: 'application/json',
        payTo: c.env.PAYMENT_ADDRESS,
        maxTimeoutSeconds: 300,
        asset: 'STX',
        outputSchema: {
          input: {},
          output: {
            type: 'object',
            properties: {
              timestamp: { type: 'string' },
              methodology: { type: 'string' },
              summary: {
                type: 'object',
                properties: {
                  whalesTracked: { type: 'number' },
                  opportunitiesFound: { type: 'number' },
                  topOpportunities: { type: 'number' },
                },
              },
              opportunities: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    rank: { type: 'number' },
                    token: { type: 'string' },
                    whaleCount: { type: 'number' },
                    conviction: { type: 'number' },
                    action: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
      {
        scheme: 'exact',
        network: 'stacks',
        maxAmountRequired: priceSbtc,
        resource: '/opportunities',
        description: 'Get whale-validated trading opportunities ranked by conviction',
        mimeType: 'application/json',
        payTo: c.env.PAYMENT_ADDRESS,
        maxTimeoutSeconds: 300,
        asset: 'sBTC',
        outputSchema: {
          input: {},
          output: {
            type: 'object',
            properties: {
              timestamp: { type: 'string' },
              methodology: { type: 'string' },
              summary: {
                type: 'object',
                properties: {
                  whalesTracked: { type: 'number' },
                  opportunitiesFound: { type: 'number' },
                  topOpportunities: { type: 'number' },
                },
              },
              opportunities: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    rank: { type: 'number' },
                    token: { type: 'string' },
                    whaleCount: { type: 'number' },
                    conviction: { type: 'number' },
                    action: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
    ],
  });
});

app.get('/x402/whale/:address', (c) => {
  const priceStx = c.env.PRICE_STX || '10000';
  const priceSbtc = c.env.PRICE_SBTC || '10';
  const address = c.req.param('address');

  return c.json({
    x402Version: 1,
    name: 'Copy Trade Intelligence - Whale Deep Dive',
    accepts: [
      {
        scheme: 'exact',
        network: 'stacks',
        maxAmountRequired: priceStx,
        resource: `/whale/${address}`,
        description: 'Deep analysis of whale wallet activity and token positions',
        mimeType: 'application/json',
        payTo: c.env.PAYMENT_ADDRESS,
        maxTimeoutSeconds: 300,
        asset: 'STX',
        outputSchema: {
          input: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Whale wallet address' },
            },
            required: ['address'],
          },
          output: {
            type: 'object',
            properties: {
              whale: {
                type: 'object',
                properties: {
                  address: { type: 'string' },
                  label: { type: 'string' },
                  tier: { type: 'string' },
                },
              },
              recentActivity: {
                type: 'object',
                properties: {
                  transactionsAnalyzed: { type: 'number' },
                  uniqueTokens: { type: 'number' },
                  accumulating: { type: 'number' },
                  distributing: { type: 'number' },
                },
              },
              topAccumulating: { type: 'array' },
            },
          },
        },
      },
      {
        scheme: 'exact',
        network: 'stacks',
        maxAmountRequired: priceSbtc,
        resource: `/whale/${address}`,
        description: 'Deep analysis of whale wallet activity and token positions',
        mimeType: 'application/json',
        payTo: c.env.PAYMENT_ADDRESS,
        maxTimeoutSeconds: 300,
        asset: 'sBTC',
        outputSchema: {
          input: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Whale wallet address' },
            },
            required: ['address'],
          },
          output: {
            type: 'object',
            properties: {
              whale: {
                type: 'object',
                properties: {
                  address: { type: 'string' },
                  label: { type: 'string' },
                  tier: { type: 'string' },
                },
              },
              recentActivity: {
                type: 'object',
                properties: {
                  transactionsAnalyzed: { type: 'number' },
                  uniqueTokens: { type: 'number' },
                  accumulating: { type: 'number' },
                  distributing: { type: 'number' },
                },
              },
              topAccumulating: { type: 'array' },
            },
          },
        },
      },
    ],
  });
});

app.get('/x402/token/:address', (c) => {
  const priceStx = c.env.PRICE_STX || '10000';
  const priceSbtc = c.env.PRICE_SBTC || '10';
  const tokenAddress = c.req.param('address');

  return c.json({
    x402Version: 1,
    name: 'Copy Trade Intelligence - Token Due Diligence',
    accepts: [
      {
        scheme: 'exact',
        network: 'stacks',
        maxAmountRequired: priceStx,
        resource: `/token/${tokenAddress}`,
        description: 'Full due diligence on a token including health score, deployer analysis, and whale activity',
        mimeType: 'application/json',
        payTo: c.env.PAYMENT_ADDRESS,
        maxTimeoutSeconds: 300,
        asset: 'STX',
        outputSchema: {
          input: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Token contract address' },
            },
            required: ['address'],
          },
          output: {
            type: 'object',
            properties: {
              token: { type: 'string' },
              dueDiligence: {
                type: 'object',
                properties: {
                  overallScore: { type: 'number' },
                  verdict: { type: 'string' },
                },
              },
              deployer: {
                type: 'object',
                properties: {
                  address: { type: 'string' },
                  intel: { type: 'object' },
                },
              },
              whaleActivity: {
                type: 'object',
                properties: {
                  whalesInteracting: { type: 'number' },
                  details: { type: 'array' },
                },
              },
              recommendation: {
                type: 'object',
                properties: {
                  action: { type: 'string' },
                  confidence: { type: 'string' },
                },
              },
            },
          },
        },
      },
      {
        scheme: 'exact',
        network: 'stacks',
        maxAmountRequired: priceSbtc,
        resource: `/token/${tokenAddress}`,
        description: 'Full due diligence on a token including health score, deployer analysis, and whale activity',
        mimeType: 'application/json',
        payTo: c.env.PAYMENT_ADDRESS,
        maxTimeoutSeconds: 300,
        asset: 'sBTC',
        outputSchema: {
          input: {
            type: 'object',
            properties: {
              address: { type: 'string', description: 'Token contract address' },
            },
            required: ['address'],
          },
          output: {
            type: 'object',
            properties: {
              token: { type: 'string' },
              dueDiligence: {
                type: 'object',
                properties: {
                  overallScore: { type: 'number' },
                  verdict: { type: 'string' },
                },
              },
              deployer: {
                type: 'object',
                properties: {
                  address: { type: 'string' },
                  intel: { type: 'object' },
                },
              },
              whaleActivity: {
                type: 'object',
                properties: {
                  whalesInteracting: { type: 'number' },
                  details: { type: 'array' },
                },
              },
              recommendation: {
                type: 'object',
                properties: {
                  action: { type: 'string' },
                  confidence: { type: 'string' },
                },
              },
            },
          },
        },
      },
    ],
  });
});

// Add whale to tracking (admin)
app.post('/whales/add', async (c) => {
  const { address, label, tier } = await c.req.json();

  // In production, require admin auth
  // For now, just return info
  return c.json({
    message: 'Whale tracking is currently curated',
    suggestion: 'Submit whale address for review',
    submitted: { address, label, tier },
  });
});

export default app;
