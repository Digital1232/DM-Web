const PLATFORMS = {
    instagram: {
        name: 'Instagram', edge: 'media',
        fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count'
    },
    facebook: {
        name: 'Facebook', edge: 'published_posts',
        fields: 'id,message,created_time,permalink_url,shares,reactions.type(LIKE).limit(0).summary(true),attachments{type,media_type,target,title}'
    }
};

function count(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function metricValues(result) {
    return Object.fromEntries((result.data || []).map(metric => [
        metric.name, metric.total_value?.value ?? metric.values?.at(-1)?.value
    ]));
}

function postLink(url) {
    if (!url) return '';
    try {
        const link = new URL(url, 'https://www.facebook.com');
        if (link.protocol === 'https:' && /(^|\.)(facebook\.com|instagram\.com)$/.test(link.hostname)) {
            const params = new URLSearchParams();
            for (const key of ['v', 'story_fbid', 'id']) {
                const value = link.searchParams.get(key);
                if (value && /^\d+$/.test(value)) params.set(key, value);
            }
            return link.origin + link.pathname + (params.size ? '?' + params : '');
        }
    } catch { /* Invalid permalink */ }
    return '';
}

async function fetchVideoPage(graph, account, source, start, end, after, userToken) {
    const platform = PLATFORMS[source];
    const owner = source === 'instagram' ? account.instagram_business_account?.id : account.id;
    if (!owner) return { rows: [], next: null, skipped: true };
    const limit = source === 'facebook' ? 20 : 12;
    const token = source === 'instagram' ? userToken : account.access_token;
    const listing = await graph(`${owner}/${platform.edge}`, token, {
        fields: platform.fields, limit,
        ...(source === 'instagram' ? {} : { since: start, until: end }),
        ...(after ? { after } : {})
    });
    const posts = listing.data || [];
    const candidates = posts.filter(post => {
        const timestamp = Date.parse(post.timestamp || post.created_time);
        return timestamp >= start * 1000 && timestamp < end * 1000;
    }).flatMap(post => {
        if (source === 'instagram') return post.media_type === 'VIDEO' ? [{ post, id: post.id }] : [];
        const video = post.attachments?.data?.find(a =>
            a.target?.id && (a.media_type === 'video' || /video|reel/i.test(a.type || ''))
        );
        const reelId = /\/reels?\/(\d+)/i.exec(post.permalink_url || '')?.[1];
        if (!video && !reelId) return [];
        return [{
            post, id: video?.target.id || reelId, attachmentTitle: video?.title,
            reels: !!reelId || /reel/i.test(video?.type || '')
        }];
    });

    const rows = [];
    for (let offset = 0; offset < candidates.length; offset += 4) {
        const batch = await Promise.all(candidates.slice(offset, offset + 4).map(async ({ post, id, attachmentTitle, reels }) => {
            const instagram = source === 'instagram';
            const metric = instagram ? 'views,shares' : reels
                ? 'fb_reels_total_plays,post_video_likes_by_reaction_type,post_video_social_actions'
                : 'total_video_views';
            let values = {};
            try {
                values = metricValues(await graph(`${id}/${instagram ? 'insights' : 'video_insights'}`, token, { metric }));
            } catch (error) {
                if (error.code === 190) throw error;
            }
            const postingDate = (post.timestamp || post.created_time).slice(0, 10);
            const title = [post.title, attachmentTitle, post.caption, post.message, post.description]
                .map(value => String(value || '').trim()).find(Boolean);
            const reactionTypes = values.post_video_likes_by_reaction_type;
            const actions = values.post_video_social_actions;
            const link = postLink(post.permalink || post.permalink_url);
            const metrics = {
                views: count(instagram ? values.views : reels ? values.fb_reels_total_plays : values.total_video_views),
                likes: count(instagram ? post.like_count : post.reactions?.summary?.total_count ??
                    reactionTypes?.LIKE ?? reactionTypes?.like ?? reactionTypes),
                shares: count(instagram ? values.shares : post.shares?.count ?? actions?.share ?? actions?.shares),
                comments: count(instagram ? post.comments_count : reels ? actions?.comment ?? actions?.comments : null)
            };
            return {
                id: String(id), platform: platform.name, postingDate,
                title: title?.split(/\r?\n/)[0].slice(0, 240) || 'Untitled video',
                link, postType: 'Video', ...metrics
            };
        }));
        rows.push(...batch);
    }

    // Instagram lists media newest first and may ignore date filters.
    const beforeRange = source === 'instagram' && posts.some(post => Date.parse(post.timestamp) < start * 1000);
    return {
        rows, next: !beforeRange && listing.paging?.next ? listing.paging.cursors?.after || null : null
    };
}

function isVideoSource(value) {
    return Object.hasOwn(PLATFORMS, value);
}

module.exports = { fetchVideoPage, isVideoSource };
