/**
 * Meta Integration API - Consolidated Serverless Handler
 * Handles all Meta OAuth and connection endpoints
 * Deployed to Vercel as a single serverless function
 */

const admin = require('firebase-admin');
const fetch = require('node-fetch');
const crypto = require('crypto');
const { applyCors } = require('./_auth');
const { fetchVideoPage, isVideoSource } = require('../lib/meta-video-analytics.cjs');

// ════════════════════════════════════════════════════════════════════
// INITIALIZATION
// ════════════════════════════════════════════════════════════════════

// Initialize Firebase Admin SDK
if (!admin.apps.length) {
    const serviceAccount = {
        type: process.env.FIREBASE_TYPE || 'service_account',
        project_id: process.env.FIREBASE_PROJECT_ID,
        private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
        private_key: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
        client_email: process.env.FIREBASE_CLIENT_EMAIL,
        client_id: process.env.FIREBASE_CLIENT_ID,
        auth_uri: process.env.FIREBASE_AUTH_URI || 'https://accounts.google.com/o/oauth2/auth',
        token_uri: process.env.FIREBASE_TOKEN_URI || 'https://oauth2.googleapis.com/token',
        auth_provider_x509_cert_url: process.env.FIREBASE_AUTH_PROVIDER_X509_CERT_URL || 'https://www.googleapis.com/oauth2/v1/certs',
    };

    admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
    });
}

const db = admin.firestore();

// ════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ════════════════════════════════════════════════════════════════════

const META_CONFIG = {
    APP_ID: process.env.FACEBOOK_APP_ID,
    APP_SECRET: process.env.FACEBOOK_APP_SECRET,
    REDIRECT_URI: `${process.env.APP_URL || 'https://dm-fcr6shc1p-digital1232s-projects.vercel.app'}/api/meta/callback`,
    GRAPH_API_VERSION: 'v19.0',
    ANALYTICS_GRAPH_API_VERSION: process.env.META_GRAPH_API_VERSION || 'v25.0',
    ENCRYPTION_KEY: process.env.MARKETING_HUB_ENCRYPTION_KEY || '',
};

// ════════════════════════════════════════════════════════════════════
// UTILITIES
// ════════════════════════════════════════════════════════════════════

/**
 * Encrypt a string using AES-256-CBC
 */
function encrypt(text) {
    if (!META_CONFIG.ENCRYPTION_KEY) {
        throw new Error('Encryption key not configured');
    }
    
    const key = crypto
        .createHash('sha256')
        .update(String(META_CONFIG.ENCRYPTION_KEY))
        .digest();
    
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    
    return iv.toString('hex') + ':' + encrypted;
}

/**
 * Decrypt a string using AES-256-CBC
 */
function decrypt(text) {
    if (!META_CONFIG.ENCRYPTION_KEY) {
        throw new Error('Encryption key not configured');
    }
    
    const key = crypto
        .createHash('sha256')
        .update(String(META_CONFIG.ENCRYPTION_KEY))
        .digest();
    
    const parts = text.split(':');
    const iv = Buffer.from(parts[0], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    
    let decrypted = decipher.update(parts[1], 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    
    return decrypted;
}

/**
 * Generate CSRF state token
 */
function generateState() {
    return crypto.randomBytes(32).toString('hex');
}

/**
 * Verify authentication from request
 */
async function verifyAuth(req) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new Error('Unauthorized: Missing bearer token');
    }
    
    const token = authHeader.substring(7);
    try {
        const decodedToken = await admin.auth().verifyIdToken(token);
        return decodedToken;
    } catch (error) {
        throw new Error('Unauthorized: Invalid token');
    }
}

/**
 * Log audit event
 */
async function logAudit(userId, action, details) {
    try {
        await db.collection('meta_audit_log').add({
            userId,
            action,
            details,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });
    } catch (error) {
        console.error('Failed to log audit:', error);
    }
}

// ════════════════════════════════════════════════════════════════════
// OAUTH FLOW HANDLERS
// ════════════════════════════════════════════════════════════════════

/**
 * Initiate OAuth flow - returns URL to redirect user to
 */
async function handleConnect(req, res, decodedToken) {
    try {
        const analytics = req.body?.analytics === true;
        // Generate and store CSRF state
        const state = generateState();
        await db.collection('meta_oauth_state').add({
            userId: decodedToken.uid,
            state,
            analytics,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            expiresAt: admin.firestore.Timestamp.fromDate(new Date(Date.now() + 10 * 60 * 1000)), // 10 min expiry
        });

        const scope = analytics ? [
            'pages_show_list',
            'pages_read_engagement',
            'pages_manage_engagement',
            'read_insights',
            'instagram_basic',
            'instagram_manage_insights',
        ] : [
            'pages_read_user_content',
            'pages_read_engagement',
            'instagram_basic',
            'instagram_graph_api',
            'business_management',
            'ads_management',
            'leads_retrieval',
        ];

        const version = analytics ? META_CONFIG.ANALYTICS_GRAPH_API_VERSION : META_CONFIG.GRAPH_API_VERSION;
        const oauthUrl = `https://www.facebook.com/${version}/dialog/oauth?` +
            `client_id=${META_CONFIG.APP_ID}` +
            `&redirect_uri=${encodeURIComponent(META_CONFIG.REDIRECT_URI)}` +
            `&scope=${scope.join(',')}` +
            `&state=${state}` +
            `&response_type=code${analytics ? '&auth_type=rerequest' : ''}`;

        await logAudit(decodedToken.uid, 'oauth_initiated', { redirectUrl: oauthUrl });

        return res.status(200).json({
            success: true,
            oauthUrl,
        });
    } catch (error) {
        console.error('Connect error:', error);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
}

/**
 * Handle OAuth callback - exchange code for token
 */
async function handleCallback(req, res) {
    try {
        const { code, state } = req.query;

        if (!code || !state) {
            return res.status(400).json({
                success: false,
                message: 'Missing code or state parameter',
            });
        }

        // Verify state token
        const stateDoc = await db
            .collection('meta_oauth_state')
            .where('state', '==', state)
            .limit(1)
            .get();

        if (stateDoc.empty) {
            return res.status(400).json({
                success: false,
                message: 'Invalid or expired state token',
            });
        }

        const stateData = stateDoc.docs[0].data();
        const userId = stateData.userId;

        // Clean up used state token
        await stateDoc.docs[0].ref.delete();

        if (!stateData.expiresAt || Date.now() >= stateData.expiresAt.toMillis()) {
            return res.status(400).json({
                success: false,
                message: 'Expired state token',
            });
        }

        // Exchange code for access token
        const tokenUrl = `https://graph.facebook.com/${stateData.analytics ? META_CONFIG.ANALYTICS_GRAPH_API_VERSION : META_CONFIG.GRAPH_API_VERSION}/oauth/access_token`;
        const tokenResponse = await fetch(
            tokenUrl,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    client_id: META_CONFIG.APP_ID,
                    client_secret: META_CONFIG.APP_SECRET,
                    redirect_uri: META_CONFIG.REDIRECT_URI,
                    code,
                }).toString(),
            }
        );

        const tokenData = await tokenResponse.json();

        if (!tokenData.access_token) {
            throw new Error(tokenData.error?.message || 'Failed to get access token');
        }

        if (stateData.analytics) {
            const exchange = await fetch(tokenUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    grant_type: 'fb_exchange_token',
                    client_id: META_CONFIG.APP_ID,
                    client_secret: META_CONFIG.APP_SECRET,
                    fb_exchange_token: tokenData.access_token,
                }).toString(),
            });
            const longLived = await exchange.json();
            if (!longLived.access_token) throw new Error('Meta could not extend the Insights authorization. Try connecting again.');
            await db.collection('meta_connections').doc(userId).set({
                analyticsAccessToken: encrypt(longLived.access_token)
            }, { merge: true });
            await logAudit(userId, 'analytics_oauth_completed', {});
            const frontend = (process.env.FRONTEND_URL || 'https://onedesk.vilpower.com').replace(/\/+$/, '');
            return res.redirect(302, `${frontend}/#social-analytics`);
        }

        // Get user info from Facebook
        const meResponse = await fetch(
            `https://graph.facebook.com/${META_CONFIG.GRAPH_API_VERSION}/me?fields=id,name,email,picture&access_token=${tokenData.access_token}`
        );
        const meData = await meResponse.json();

        // Get Instagram account connected to the user
        const instagramResponse = await fetch(
            `https://graph.facebook.com/${META_CONFIG.GRAPH_API_VERSION}/me?fields=ig_user&access_token=${tokenData.access_token}`
        );
        const instagramData = await instagramResponse.json();

        // Encrypt and store connection data
        const encryptedToken = encrypt(tokenData.access_token);

        const connectionData = {
            userId,
            facebookId: meData.id,
            facebookName: meData.name,
            facebookEmail: meData.email,
            profilePicture: meData.picture?.data?.url || '',
            accessToken: encryptedToken,
            tokenType: tokenData.token_type,
            connectedAt: admin.firestore.FieldValue.serverTimestamp(),
            lastSync: null,
            igUserId: instagramData.ig_user?.id || null,
            status: 'connected',
        };

        // Store in Firestore
        await db.collection('meta_connections').doc(userId).set(connectionData, { merge: true });

        await logAudit(userId, 'oauth_completed', {
            facebookId: meData.id,
            facebookName: meData.name,
        });

        // Redirect to success page
        const frontendUrl = process.env.FRONTEND_URL || 'https://dm-fcr6shc1p-digital1232s-projects.vercel.app';
        return res.redirect(302, `${frontendUrl}?meta=connected&userId=${userId}`);
    } catch (error) {
        console.error('Callback error:', error);
        const frontendUrl = process.env.FRONTEND_URL || 'https://dm-fcr6shc1p-digital1232s-projects.vercel.app';
        return res.redirect(302, `${frontendUrl}?meta=error&message=${encodeURIComponent(error.message)}`);
    }
}

// ════════════════════════════════════════════════════════════════════
// CONNECTION DATA HANDLERS
// ════════════════════════════════════════════════════════════════════

/**
 * Get stored Meta connection data
 */
async function handleProfile(req, res, decodedToken) {
    try {
        const doc = await db.collection('meta_connections').doc(decodedToken.uid).get();

        if (!doc.exists) {
            return res.status(404).json({
                success: false,
                message: 'No Meta connection found',
            });
        }

        const data = doc.data();
        
        // Don't return the encrypted token
        delete data.accessToken;

        return res.status(200).json({
            success: true,
            data,
        });
    } catch (error) {
        console.error('Profile error:', error);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
}

/**
 * Refresh/validate connection
 */
async function handleRefresh(req, res, decodedToken) {
    try {
        const doc = await db.collection('meta_connections').doc(decodedToken.uid).get();

        if (!doc.exists) {
            return res.status(404).json({
                success: false,
                message: 'No Meta connection found',
            });
        }

        // In a real implementation, you would check token validity here
        const data = doc.data();
        delete data.accessToken;

        return res.status(200).json({
            success: true,
            data,
        });
    } catch (error) {
        console.error('Refresh error:', error);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
}

/**
 * Sync latest Meta data
 */
async function handleSync(req, res, decodedToken) {
    try {
        const doc = await db.collection('meta_connections').doc(decodedToken.uid).get();

        if (!doc.exists) {
            return res.status(404).json({
                success: false,
                message: 'No Meta connection found',
            });
        }

        const data = doc.data();
        const accessToken = decrypt(data.accessToken);

        // Fetch latest Instagram follower count (example)
        let followers = 0;
        if (data.igUserId) {
            try {
                const igResponse = await fetch(
                    `https://graph.instagram.com/${data.igUserId}?fields=followers_count&access_token=${accessToken}`
                );
                const igData = await igResponse.json();
                followers = igData.followers_count || 0;
            } catch (error) {
                console.warn('Failed to fetch Instagram data:', error);
            }
        }

        // Update sync time and data
        await db.collection('meta_connections').doc(decodedToken.uid).update({
            lastSync: admin.firestore.FieldValue.serverTimestamp(),
            igFollowers: followers,
        });

        await db.collection('meta_sync_log').add({
            userId: decodedToken.uid,
            syncedAt: admin.firestore.FieldValue.serverTimestamp(),
            followers,
        });

        return res.status(200).json({
            success: true,
            synced: true,
            followers,
        });
    } catch (error) {
        console.error('Sync error:', error);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
}

// ════════════════════════════════════════════════════════════════════
// SOCIAL VIDEO ANALYTICS
// ════════════════════════════════════════════════════════════════════

async function analyticsGraph(path, token, params) {
    const url = new URL(`https://graph.facebook.com/${META_CONFIG.ANALYTICS_GRAPH_API_VERSION}/${path}`);
    url.search = new URLSearchParams(params);
    const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000)
    });
    const payload = await response.json();
    if (!response.ok || payload.error) {
        const code = payload.error?.code;
        const error = new Error(code === 190
            ? 'Your Meta connection has expired. Use Authorize Meta Insights to reconnect.'
            : `Meta could not read this data (code ${code || response.status}). Check Page access and Insights permissions.`);
        error.code = code;
        error.status = code === 190 ? 401 : 502;
        throw error;
    }
    return payload;
}

const ANALYTICS_PAGE_FIELDS = 'id,name,access_token,instagram_business_account{id,username}';

async function handleAnalytics(req, res, decodedToken, endpoint) {
    try {
        const connection = db.collection('meta_connections').doc(decodedToken.uid);
        const data = (await connection.get()).data();
        if (!data?.analyticsAccessToken && !data?.accessToken) {
            return res.status(409).json({ message: 'Use Authorize Meta Insights to connect before syncing.' });
        }
        const token = decrypt(data.analyticsAccessToken || data.accessToken);
        const mappings = data.analyticsClients || [];
        if (endpoint === 'analytics-accounts') {
            const pages = [];
            let after;
            do {
                const list = await analyticsGraph('me/accounts', token, {
                    fields: ANALYTICS_PAGE_FIELDS, limit: 100, ...(after ? { after } : {})
                });
                for (const page of list.data || []) {
                    if (page.access_token) pages.push({
                        id: page.id,
                        name: page.name,
                        instagram: page.instagram_business_account?.username || ''
                    });
                }
                const next = list.paging?.next && list.paging.cursors?.after;
                if (!next || after === next) break;
                after = next;
            } while (true);
            return res.status(200).json({ pages, mappings });
        }

        const { client, pageId, source, startDate, endDate, after } = req.body || {};
        if (typeof client !== 'string' || !client.trim() || client !== client.trim() || client.length > 150 ||
            typeof pageId !== 'string' || !/^\d{1,30}$/.test(pageId)) {
            return res.status(400).json({ message: 'Select a client and an authorized Facebook Page.' });
        }
        const clientKey = client.toLowerCase();
        if (endpoint === 'analytics-link') {
            const account = await analyticsGraph(pageId, token, { fields: ANALYTICS_PAGE_FIELDS });
            if (account.id !== pageId || !account.access_token) {
                return res.status(403).json({ message: 'The connected Meta account does not manage this Page.' });
            }
            await db.runTransaction(async transaction => {
                const latest = (await transaction.get(connection)).data();
                if (!latest?.analyticsAccessToken && !latest?.accessToken) throw Object.assign(new Error('Authorize Meta Insights to continue.'), { status: 409 });
                const current = latest.analyticsClients || [];
                if (current.some(item => item.pageId === pageId && item.client.toLowerCase() !== clientKey)) {
                    throw Object.assign(new Error('This Facebook Page is already linked to another client.'), { status: 409 });
                }
                transaction.update(connection, {
                    analyticsClients: [...current.filter(item => item.client.toLowerCase() !== clientKey), { client, pageId }]
                });
            });
            return res.status(200).json({ client, pageId });
        }

        const parseDay = value => {
            if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
            const timestamp = Date.parse(value + 'T00:00:00Z');
            return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp / 1000 : NaN;
        };
        const start = parseDay(startDate);
        const end = parseDay(endDate) + 86400;
        if (!isVideoSource(source) || !Number.isFinite(start) || !Number.isFinite(end) ||
            end <= start || end - start > 90 * 86400 ||
            (after != null && (typeof after !== 'string' || after.length > 2048))) {
            return res.status(400).json({ message: 'Select a valid date range of up to 90 days.' });
        }
        if (!mappings.some(item => item.client.toLowerCase() === clientKey && item.pageId === pageId)) {
            return res.status(403).json({ message: 'Link this client to the selected Page before syncing.' });
        }
        const account = await analyticsGraph(pageId, token, { fields: ANALYTICS_PAGE_FIELDS });
        if (account.id !== pageId || !account.access_token) {
            return res.status(403).json({ message: 'The connected Meta account no longer manages this Page.' });
        }
        return res.status(200).json(await fetchVideoPage(analyticsGraph, account, source, start, end, after, token));
    } catch (error) {
        if (!error.status) console.error('[META] Analytics request failed:', error.name);
        return res.status(error.status || 502).json({ message: error.status ? error.message : 'Meta analytics could not be loaded. Try again.' });
    }
}

/** Disconnect Meta account. */
async function handleDisconnect(req, res, decodedToken) {
    try {
        const doc = await db.collection('meta_connections').doc(decodedToken.uid).get();

        if (!doc.exists) {
            return res.status(404).json({
                success: false,
                message: 'No Meta connection found',
            });
        }

        await db.collection('meta_connections').doc(decodedToken.uid).delete();

        await logAudit(decodedToken.uid, 'disconnected', {});

        return res.status(200).json({
            success: true,
            message: 'Meta account disconnected',
        });
    } catch (error) {
        console.error('Disconnect error:', error);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
}

// ════════════════════════════════════════════════════════════════════
// VERCEL SERVERLESS HANDLER
// ════════════════════════════════════════════════════════════════════

module.exports = async (req, res) => {
    console.log('[META] Request:', { method: req.method, path: req.url.split('?')[0] });
    
    // Enable CORS (allowlist only, never reflect arbitrary origins with credentials)
    applyCors(req, res, {
        methods: 'GET,OPTIONS,PATCH,DELETE,POST,PUT',
        headers: 'X-CSRF-Token,X-Requested-With,Accept,Accept-Version,Content-Length,Content-MD5,Content-Type,Date,X-Api-Version,Authorization',
        credentials: true
    });

    if (req.method === 'OPTIONS') {
        console.log('[META] OPTIONS request');
        res.status(200).end();
        return;
    }

    try {
        // Parse the URL path correctly
        // req.url could be: /connect, /callback, /profile, /sync, /disconnect, or with query params
        const urlPath = req.url.split('?')[0]; // Remove query string
        const pathParts = urlPath.split('/').filter(Boolean); // Remove empty strings
        console.log('[META] Parsed path parts:', pathParts);
        
        // Handle callback first (no auth required)
        if (req.method === 'GET' && pathParts[pathParts.length - 1] === 'callback') {
            console.log('[META] Routing to callback');
            return handleCallback(req, res);
        }

        // All other routes require authentication
        console.log('[META] Verifying auth...');
        const decodedToken = await verifyAuth(req);
        console.log('[META] Auth verified for user:', decodedToken.uid);

        const endpoint = pathParts[pathParts.length - 1]; // Get the last part of the path
        console.log('[META] Routing to endpoint:', endpoint);

        if ((req.method === 'GET' && endpoint === 'analytics-accounts') ||
            (req.method === 'POST' && ['analytics-link', 'analytics-videos'].includes(endpoint))) {
            return handleAnalytics(req, res, decodedToken, endpoint);
        }

        if (req.method === 'POST' && endpoint === 'connect') {
            console.log('[META] Routing to connect');
            return handleConnect(req, res, decodedToken);
        } else if (req.method === 'GET' && endpoint === 'profile') {
            console.log('[META] Routing to profile');
            return handleProfile(req, res, decodedToken);
        } else if (req.method === 'POST' && endpoint === 'refresh') {
            console.log('[META] Routing to refresh');
            return handleRefresh(req, res, decodedToken);
        } else if (req.method === 'POST' && endpoint === 'sync') {
            console.log('[META] Routing to sync');
            return handleSync(req, res, decodedToken);
        } else if (req.method === 'POST' && endpoint === 'disconnect') {
            console.log('[META] Routing to disconnect');
            return handleDisconnect(req, res, decodedToken);
        }

        console.log('[META] No route matched for endpoint:', endpoint);
        return res.status(404).json({
            success: false,
            message: 'Endpoint not found: ' + endpoint,
        });
    } catch (error) {
        console.error('[META] Handler error:', error);
        return res.status(error.message.includes('Unauthorized') ? 401 : 500).json({
            success: false,
            message: error.message,
        });
    }
};
