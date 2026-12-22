import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const shops = sqliteTable('shops', {
  id: text('id').primaryKey(), ownerUserId: text('owner_user_id').notNull().unique(),
  slug: text('slug').notNull().unique(), name: text('name').notNull(),
  instagramHandle: text('instagram_handle').notNull().default(''), whatsappNumber: text('whatsapp_number').notNull().default(''),
  description: text('description').notNull().default(''), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
});
export const media = sqliteTable('media', {
  id: text('id').primaryKey(), shopId: text('shop_id').notNull().references(() => shops.id),
  objectKey: text('object_key').notNull().unique(), mimeType: text('mime_type').notNull(), byteSize: integer('byte_size').notNull(),
  kind: text('kind').notNull(), createdAt: text('created_at').notNull(),
}, table => [index('media_shop_idx').on(table.shopId)]);
export const products = sqliteTable('products', {
  id: text('id').primaryKey(), shopId: text('shop_id').notNull().references(() => shops.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default(''), description: text('description').notNull().default(''),
  listingType: text('listing_type').notNull().default('sale'), securityDeposit: text('security_deposit').notNull().default(''),
  price: text('price').notNull().default(''), sizesJson: text('sizes_json').notNull().default('[]'),
  fabric: text('fabric').notNull().default(''), work: text('work').notNull().default(''), availability: text('availability').notNull().default(''),
  colour: text('colour').notNull().default(''), category: text('category').notNull().default(''), reelUrl: text('reel_url').notNull().default(''),
  photoMediaId: text('photo_media_id').references(() => media.id), videoMediaId: text('video_media_id').references(() => media.id),
  photoMediaIdsJson: text('photo_media_ids_json').notNull().default('[]'), reelsJson: text('reels_json').notNull().default('[]'),
  factsConfirmed: integer('facts_confirmed').notNull().default(0), status: text('status').notNull().default('draft'),
  version: integer('version').notNull().default(1), createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(),
}, table => [index('products_shop_status_idx').on(table.shopId, table.status)]);
export const uploadRateLimits = sqliteTable('upload_rate_limits', {
  shopId: text('shop_id').notNull(), windowStart: text('window_start').notNull(), count: integer('count').notNull(),
}, table => [primaryKey({ columns: [table.shopId, table.windowStart] })]);
export const bridgeState = sqliteTable('bridge_state', {
  id: text('id').primaryKey(), heartbeat: integer('heartbeat').notNull(), available: integer('available').notNull(), reason: text('reason').notNull(),
});
export const tryonJobs = sqliteTable('tryon_jobs', {
  id: text('id').primaryKey(), requestId: text('request_id').notNull(), shopId: text('shop_id').notNull(), userId: text('user_id').notNull(),
  tokenHash: text('token_hash').notNull(), inputHash: text('input_hash').notNull(), sourceMediaId: text('source_media_id').notNull(),
  productSnapshot: text('product_snapshot').notNull(), inputKey: text('input_key'), status: text('status').notNull(),
  resultKey: text('result_key'), resultMime: text('result_mime'), error: text('error'), claimToken: text('claim_token'),
  createdAt: integer('created_at').notNull(), updatedAt: integer('updated_at').notNull(), expiresAt: integer('expires_at').notNull(),
}, table => [uniqueIndex('tryon_request_idx').on(table.userId, table.requestId), index('tryon_queue_idx').on(table.status, table.createdAt)]);
export const tryonObjects = sqliteTable('tryon_objects', {
  objectKey: text('object_key').primaryKey(), jobId: text('job_id').notNull(), createdAt: integer('created_at').notNull(),
}, table => [index('tryon_objects_job_idx').on(table.jobId)]);
export const catalogSources = sqliteTable('catalog_sources', {
  id: text('id').primaryKey(), shopId: text('shop_id').notNull().references(() => shops.id),
  sourceKind: text('source_kind').notNull(), sourceKey: text('source_key').notNull(), sourceUrl: text('source_url').notNull(),
  productId: text('product_id').notNull().references(() => products.id), requestId: text('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(), createdAt: text('created_at').notNull(),
}, table => [uniqueIndex('catalog_source_identity_idx').on(table.shopId,table.sourceKind,table.sourceKey),uniqueIndex('catalog_source_request_idx').on(table.shopId,table.requestId),index('catalog_sources_shop_idx').on(table.shopId,table.createdAt)]);
export const catalogIntakeRequests = sqliteTable('catalog_intake_requests', {
  shopId: text('shop_id').notNull().references(() => shops.id), requestId: text('request_id').notNull(),
  payloadHash: text('payload_hash').notNull(), sourceId: text('source_id').notNull().references(() => catalogSources.id), createdAt: text('created_at').notNull(),
}, table => [primaryKey({columns:[table.shopId,table.requestId]})]);

export const instagramImportJobs = sqliteTable('instagram_import_jobs', {
  retryCaptureId: text('retry_capture_id'),
  id: text('id').primaryKey(), shopId: text('shop_id').notNull().references(() => shops.id),
  userId: text('user_id').notNull(), requestId: text('request_id').notNull(), inputHash: text('input_hash').notNull(),
  profileUrl: text('profile_url').notNull(), profileHandle: text('profile_handle').notNull(), postLimit: integer('post_limit').notNull(),
  status: text('status').notNull(), claimToken: text('claim_token'),
  collected: integer('collected').notNull().default(0), analyzed: integer('analyzed').notNull().default(0),
  total: integer('total').notNull().default(0), createdCount: integer('created_count').notNull().default(0), reusedCount: integer('reused_count').notNull().default(0),
  nextIndex: integer('next_index').notNull().default(0), resultHash: text('result_hash'), applyLock: text('apply_lock'), applyLockAt: integer('apply_lock_at'),
  error: text('error'), createdAt: integer('created_at').notNull(), updatedAt: integer('updated_at').notNull(),
  startedAt: integer('started_at'),
}, table => [uniqueIndex('instagram_request_idx').on(table.userId,table.requestId), index('instagram_queue_idx').on(table.status,table.createdAt),index('instagram_shop_idx').on(table.shopId,table.createdAt),uniqueIndex('instagram_single_processing_idx').on(sql`(1)`).where(sql`${table.status} IN ('collecting','analyzing','applying')`)]);
export const instagramImportAssets = sqliteTable('instagram_import_assets', {
  id: text('id').primaryKey(), jobId: text('job_id').notNull().references(() => instagramImportJobs.id),
  assetKey: text('asset_key').notNull(), mediaId: text('media_id').notNull().references(() => media.id),
  contentHash: text('content_hash').notNull(), ready: integer('ready').notNull().default(0), createdAt: integer('created_at').notNull(),
}, table => [uniqueIndex('instagram_asset_key_idx').on(table.jobId,table.assetKey),index('instagram_assets_job_idx').on(table.jobId)]);

export const sellerBootstraps = sqliteTable('seller_bootstraps', {
  shopId: text('shop_id').primaryKey().references(() => shops.id),
  ownerEmailHash: text('owner_email_hash').notNull().unique(),
  placeholderOwnerId: text('placeholder_owner_id').notNull().unique(),
  configHash: text('config_hash').notNull(), claimedUserId: text('claimed_user_id'),
  createdAt: text('created_at').notNull(), claimedAt: text('claimed_at'),
});

export const outreachProspects = sqliteTable('outreach_prospects', {
  id:text('id').primaryKey(),profileHandle:text('profile_handle').notNull().unique(),profileUrl:text('profile_url').notNull(),
  shopId:text('shop_id').notNull().unique().references(()=>shops.id),placeholderOwnerId:text('placeholder_owner_id').notNull().unique(),
  importRequestId:text('import_request_id').notNull(),previewToken:text('preview_token').notNull().unique(),
  createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull(),revokedAt:integer('revoked_at'),
});
export const outreachProspectProducts = sqliteTable('outreach_prospect_products', {
  prospectId:text('prospect_id').notNull().references(()=>outreachProspects.id),productId:text('product_id').notNull().references(()=>products.id),
  sourceId:text('source_id').notNull().references(()=>catalogSources.id),
  snapshotJson:text('snapshot_json').notNull(),
},table=>[primaryKey({columns:[table.prospectId,table.productId]})]);

export const metricSessions = sqliteTable('metric_sessions', {
  sessionHash: text('session_hash').primaryKey(), shopId: text('shop_id').notNull().references(() => shops.id),
  day: text('day').notNull(), source: text('source').notNull().default('direct'), createdAt: integer('created_at').notNull(),
}, table => [index('metric_sessions_shop_day_idx').on(table.shopId,table.day)]);
export const metricEvents = sqliteTable('metric_events', {
  sessionHash: text('session_hash').notNull().references(() => metricSessions.sessionHash, {onDelete:'cascade'}),
  eventKey: text('event_key').notNull(), shopId: text('shop_id').notNull().references(() => shops.id),
  day: text('day').notNull(), kind: text('kind').notNull(), productId: text('product_id'), mediaIndex: integer('media_index'),
  createdAt: integer('created_at').notNull(),
}, table => [primaryKey({columns:[table.sessionHash,table.eventKey]}),index('metric_events_shop_day_kind_idx').on(table.shopId,table.day,table.kind),index('metric_events_product_session_idx').on(table.sessionHash,table.productId,table.kind)]);

export const sellerAccounts = sqliteTable('seller_accounts', {
  id:text('id').primaryKey(), email:text('email').notNull().unique(), displayName:text('display_name').notNull(),
  passwordHash:text('password_hash').notNull(), createdAt:integer('created_at').notNull(),
});
export const sellerSessions = sqliteTable('seller_sessions', {
  tokenHash:text('token_hash').primaryKey(), userId:text('user_id').notNull().references(()=>sellerAccounts.id),
  createdAt:integer('created_at').notNull(), expiresAt:integer('expires_at').notNull(),
}, table=>[index('seller_sessions_user_idx').on(table.userId,table.createdAt),index('seller_sessions_expiry_idx').on(table.expiresAt)]);
export const sellerAuthRateLimits = sqliteTable('seller_auth_rate_limits', {
  key:text('key').primaryKey(), windowStart:integer('window_start').notNull(), count:integer('count').notNull(), expiresAt:integer('expires_at').notNull(),
}, table=>[index('seller_auth_rate_expiry_idx').on(table.expiresAt)]);
export const shopMemberships = sqliteTable('shop_memberships', {
  shopId:text('shop_id').notNull().references(()=>shops.id), userId:text('user_id').notNull(), role:text('role').notNull().default('owner'), createdAt:integer('created_at').notNull(),
}, table=>[primaryKey({columns:[table.shopId,table.userId]}),index('shop_memberships_user_idx').on(table.userId,table.createdAt)]);
export const sellerInvites = sqliteTable('seller_invites', {
  id:text('id').primaryKey(), requestId:text('request_id').notNull().unique(), inputHash:text('input_hash').notNull(),
  tokenHash:text('token_hash').notNull().unique(), shopId:text('shop_id').notNull().references(()=>shops.id), email:text('email').notNull(),
  createdAt:integer('created_at').notNull(), expiresAt:integer('expires_at').notNull(),
  consumedAt:integer('consumed_at'), consumedBy:text('consumed_by'), revokedAt:integer('revoked_at'),
}, table=>[index('seller_invites_shop_email_idx').on(table.shopId,table.email)]);

// Capture is durable before product analysis. Grouping can fail independently.
export const instagramCapturedPosts = sqliteTable('instagram_captured_posts', {
  id:text('id').primaryKey(), shopId:text('shop_id').notNull().references(()=>shops.id),
  jobId:text('job_id').notNull().references(()=>instagramImportJobs.id), sourcePostId:text('source_post_id').notNull(),
  sourceUrl:text('source_url').notNull(), position:integer('position').notNull(), caption:text('caption').notNull().default(''),
  photoMediaIdsJson:text('photo_media_ids_json').notNull().default('[]'), videoMediaId:text('video_media_id').references(()=>media.id),
  inputHash:text('input_hash').notNull(), capturedAt:text('captured_at').notNull(),
},table=>[uniqueIndex('instagram_capture_source_idx').on(table.jobId,table.sourcePostId),uniqueIndex('instagram_capture_url_idx').on(table.jobId,table.sourceUrl),uniqueIndex('instagram_capture_position_idx').on(table.jobId,table.position),index('instagram_capture_shop_idx').on(table.shopId,table.capturedAt)]);

// V2 schema: independent records; legacy tables above remain unchanged.

export const v2Accounts = sqliteTable('v2_accounts', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: integer('created_at').notNull(),
}, table => [uniqueIndex('v2_accounts_email_unique').on(table.email)]);

export const v2Sessions = sqliteTable('v2_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  accountId: text('account_id').notNull().references(() => v2Accounts.id),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, table => [index('v2_sessions_account_id_created_at_idx').on(table.accountId,table.createdAt),index('v2_sessions_expires_at_idx').on(table.expiresAt)]);

export const v2AuthLimits = sqliteTable('v2_auth_limits', {
  key: text('key').primaryKey(),
  windowStart: integer('window_start').notNull(),
  count: integer('count').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, table => [index('v2_auth_limits_expires_at_idx').on(table.expiresAt)]);

export const v2Shops = sqliteTable('v2_shops', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  instagramHandle: text('instagram_handle').notNull().default(''),
  whatsappNumber: text('whatsapp_number').notNull().default(''),
  description: text('description').notNull().default(''),
  logoAssetId: text('logo_asset_id'),
  heroAssetId: text('hero_asset_id'),
  draftVersion: integer('draft_version').notNull().default(1),
  mutationToken: text('mutation_token').notNull().default(''),
  publishedRevisionId: text('published_revision_id'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, table => [uniqueIndex('v2_shops_slug_unique').on(table.slug)]);

export const v2Memberships = sqliteTable('v2_memberships', {
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  accountId: text('account_id').notNull().references(() => v2Accounts.id),
  role: text('role').notNull().default('owner'),
  createdAt: text('created_at').notNull(),
}, table => [primaryKey({columns:[table.shopId,table.accountId]}),index('v2_memberships_account_id_created_at_idx').on(table.accountId,table.createdAt)]);

export const v2Themes = sqliteTable('v2_themes', {
  shopId: text('shop_id').primaryKey().references(() => v2Shops.id),
  configJson: text('config_json').notNull(),
  version: integer('version').notNull().default(1),
  updatedAt: text('updated_at').notNull(),
});

export const v2Assets = sqliteTable('v2_assets', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  objectKey: text('object_key').notNull(),
  sha256: text('sha256').notNull(),
  kind: text('kind').notNull(),
  mimeType: text('mime_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  width: integer('width'),
  height: integer('height'),
  durationMs: integer('duration_ms'),
  provenance: text('provenance').notNull(),
  sourcePostId: text('source_post_id'),
  parentAssetId: text('parent_asset_id'),
  frameTimestampMs: integer('frame_timestamp_ms'),
  validationStatus: text('validation_status').notNull().default('pending'),
  qualityJson: text('quality_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
}, table => [uniqueIndex('v2_assets_shop_id_sha256_unique').on(table.shopId,table.sha256),uniqueIndex('v2_assets_object_key_unique').on(table.objectKey),index('v2_assets_shop_id_validation_status_idx').on(table.shopId,table.validationStatus)]);

export const v2Products = sqliteTable('v2_products', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  title: text('title').notNull().default(''),
  description: text('description').notNull().default(''),
  priceMinor: integer('price_minor'),
  currency: text('currency').notNull().default('INR'),
  priceOnRequest: integer('price_on_request').notNull().default(1),
  sizesJson: text('sizes_json').notNull().default('[]'),
  colour: text('colour').notNull().default(''),
  fabric: text('fabric').notNull().default(''),
  work: text('work').notNull().default(''),
  availability: text('availability').notNull().default(''),
  status: text('status').notNull().default('draft'),
  sortOrder: integer('sort_order').notNull().default(0),
  version: integer('version').notNull().default(1),
  coverAssetId: text('cover_asset_id'),
  reelUrlsJson: text('reel_urls_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, table => [index('v2_products_shop_id_status_sort_order_idx').on(table.shopId,table.status,table.sortOrder)]);

export const v2ProductMeasurements = sqliteTable('v2_product_measurements', {
  productId: text('product_id').notNull().primaryKey().references(() => v2Products.id, {onDelete:'cascade'}),
  dataJson: text('data_json').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const v2ProductMedia = sqliteTable('v2_product_media', {
  productId: text('product_id').notNull().references(() => v2Products.id),
  assetId: text('asset_id').notNull().references(() => v2Assets.id),
  position: integer('position').notNull(),
  altText: text('alt_text').notNull().default(''),
}, table => [primaryKey({columns:[table.productId,table.assetId]}),index('v2_product_media_asset_id_idx').on(table.assetId)]);

export const v2Collections = sqliteTable('v2_collections', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  coverAssetId: text('cover_asset_id'),
  sortOrder: integer('sort_order').notNull().default(0),
  version: integer('version').notNull().default(1),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, table => [uniqueIndex('v2_collections_shop_id_slug_unique').on(table.shopId,table.slug),index('v2_collections_shop_id_sort_order_idx').on(table.shopId,table.sortOrder)]);

export const v2CollectionProducts = sqliteTable('v2_collection_products', {
  collectionId: text('collection_id').notNull().references(() => v2Collections.id),
  productId: text('product_id').notNull().references(() => v2Products.id),
  position: integer('position').notNull(),
}, table => [primaryKey({columns:[table.collectionId,table.productId]})]);

export const v2Publications = sqliteTable('v2_publications', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  revision: integer('revision').notNull(),
  snapshotJson: text('snapshot_json').notNull(),
  contentHash: text('content_hash').notNull(),
  publishedBy: text('published_by').notNull().references(() => v2Accounts.id),
  createdAt: text('created_at').notNull(),
}, table => [uniqueIndex('v2_publications_shop_id_revision_unique').on(table.shopId,table.revision)]);

export const v2PublicationAssets = sqliteTable('v2_publication_assets', {
  publicationId: text('publication_id').notNull().references(() => v2Publications.id),
  assetId: text('asset_id').notNull().references(() => v2Assets.id),
}, table => [primaryKey({columns:[table.publicationId,table.assetId]}),index('v2_publication_assets_asset_id_idx').on(table.assetId)]);

export const v2Sources = sqliteTable('v2_sources', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  provider: text('provider').notNull(),
  externalId: text('external_id').notNull(),
  canonicalUrl: text('canonical_url').notNull(),
  caption: text('caption').notNull().default(''),
  status: text('status').notNull().default('captured'),
  metadataJson: text('metadata_json').notNull().default('{}'),
  version: integer('version').notNull().default(1),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, table => [uniqueIndex('v2_sources_shop_id_provider_external_id_unique').on(table.shopId,table.provider,table.externalId),index('v2_sources_shop_id_created_at_idx').on(table.shopId,table.createdAt)]);

export const v2SourceAssets = sqliteTable('v2_source_assets', {
  sourceId: text('source_id').notNull().references(() => v2Sources.id),
  assetId: text('asset_id').notNull().references(() => v2Assets.id),
  position: integer('position').notNull(),
}, table => [primaryKey({columns:[table.sourceId,table.assetId]})]);

export const v2Jobs = sqliteTable('v2_jobs', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  kind: text('kind').notNull(),
  status: text('status').notNull().default('queued'),
  stage: text('stage').notNull().default('collect'),
  requestId: text('request_id').notNull(),
  inputJson: text('input_json').notNull().default('{}'),
  progressJson: text('progress_json').notNull().default('{}'),
  leaseTokenHash: text('lease_token_hash'),
  leaseExpiresAt: integer('lease_expires_at'),
  attempts: integer('attempts').notNull().default(0),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, table => [uniqueIndex('v2_jobs_shop_id_request_id_unique').on(table.shopId,table.requestId),index('v2_jobs_status_created_at_idx').on(table.status,table.createdAt),index('v2_jobs_shop_id_created_at_idx').on(table.shopId,table.createdAt)]);

export const v2Captures = sqliteTable('v2_captures', {
  id: text('id').primaryKey(),
  sourceId: text('source_id').notNull().references(() => v2Sources.id),
  jobId: text('job_id').notNull().references(() => v2Jobs.id),
  contentHash: text('content_hash').notNull(),
  metadataJson: text('metadata_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
}, table => [uniqueIndex('v2_captures_source_id_job_id_content_hash_unique').on(table.sourceId,table.jobId,table.contentHash)]);

export const v2JobStages = sqliteTable('v2_job_stages', {
  id: text('id').primaryKey(),
  jobId: text('job_id').notNull().references(() => v2Jobs.id),
  stageKey: text('stage_key').notNull(),
  sourceId: text('source_id').references(() => v2Sources.id),
  stage: text('stage').notNull(),
  status: text('status').notNull(),
  outputJson: text('output_json').notNull().default('{}'),
  attemptCount: integer('attempt_count').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
}, table => [uniqueIndex('v2_job_stages_job_id_stage_key_unique').on(table.jobId,table.stageKey)]);

export const v2Events = sqliteTable('v2_events', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  jobId: text('job_id').references(() => v2Jobs.id),
  type: text('type').notNull(),
  payloadJson: text('payload_json').notNull().default('{}'),
  createdAt: text('created_at').notNull(),
}, table => [index('v2_events_shop_id_created_at_idx').on(table.shopId,table.createdAt),index('v2_events_job_id_created_at_idx').on(table.jobId,table.createdAt)]);

export const v2MetricEvents = sqliteTable('v2_metric_events', {
  id: text('id').primaryKey(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  productId: text('product_id'),
  publicationId: text('publication_id').notNull().references(() => v2Publications.id),
  type: text('type').notNull(),
  sessionHash: text('session_hash').notNull(),
  createdAt: text('created_at').notNull(),
}, table => [index('v2_metric_events_shop_id_created_at_type_idx').on(table.shopId,table.createdAt,table.type)]);

export const v2Invitations = sqliteTable('v2_invitations', {
  id: text('id').primaryKey(),
  requestId: text('request_id').notNull(),
  inputHash: text('input_hash').notNull(),
  tokenHash: text('token_hash').notNull(),
  shopId: text('shop_id').notNull().references(() => v2Shops.id),
  email: text('email').notNull(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  consumedAt: integer('consumed_at'),
  consumedBy: text('consumed_by').references(() => v2Accounts.id),
  revokedAt: integer('revoked_at'),
}, table => [uniqueIndex('v2_invitations_request_id_unique').on(table.requestId),uniqueIndex('v2_invitations_token_hash_unique').on(table.tokenHash),index('v2_invitations_shop_id_email_idx').on(table.shopId,table.email)]);

export const v2WorkerState = sqliteTable('v2_worker_state', {
  id: text('id').primaryKey(),
  heartbeat: integer('heartbeat').notNull(),
  capabilitiesJson: text('capabilities_json').notNull().default('{}'),
});
