import { sqliteTable, text, integer, index, uniqueIndex, primaryKey } from 'drizzle-orm/sqlite-core';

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
  price: text('price').notNull().default(''), sizesJson: text('sizes_json').notNull().default('[]'),
  fabric: text('fabric').notNull().default(''), work: text('work').notNull().default(''), availability: text('availability').notNull().default(''),
  colour: text('colour').notNull().default(''), category: text('category').notNull().default(''), reelUrl: text('reel_url').notNull().default(''),
  photoMediaId: text('photo_media_id').references(() => media.id), videoMediaId: text('video_media_id').references(() => media.id),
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
