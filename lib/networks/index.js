'use strict';
const { facebook, instagram, threads } = require('./meta');
const { youtube } = require('./youtube');
const { tiktok } = require('./tiktok');
const { textFor } = require('../posts');
const { sleep } = require('./util');
const store = require('../store');

const drivers = { youtube, instagram, tiktok, facebook, threads };

function makeCtx(settings, network, post, extra = {}) {
  return {
    settings,
    network,
    post: post || null,
    net: settings.networks[network],
    target: post ? post.targets[network] || {} : {},
    media: post ? post.media : [],
    text: post ? textFor(post, network) : '',
    persist: () => store.save(),
    log: extra.log || (() => {}),
  };
}

function isDry(settings) { return !!settings.dryRun || process.env.OQ_DRYRUN === '1'; }

// In test mode nothing leaves the PC. The post "publishes" to a fake id.
async function dryPublish(ctx) {
  ctx.log(`Test mode: would post to ${ctx.network} (${ctx.media[0] ? ctx.media[0].name : 'text only'}, ${ctx.text.length} characters)`);
  await sleep(250);
  return { id: `dry-${store.uid(4)}`, url: null };
}

async function publish(settings, network, post, log) {
  const ctx = makeCtx(settings, network, post, { log });
  if (isDry(settings)) return dryPublish(ctx);
  return drivers[network].publish(ctx);
}

module.exports = { drivers, makeCtx, publish, isDry };
