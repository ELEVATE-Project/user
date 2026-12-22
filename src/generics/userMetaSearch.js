/**
 * GIN-indexed search on users.meta, switched on by USER_META_GIN_SEARCH_ENABLED.
 * Only entity types with allow_filtering = true (and model_names containing User) are covered.
 */
'use strict'
const crypto = require('crypto')
const { Op } = require('sequelize')
const database = require('@database/models/index')

const INDEX_PREFIX = 'idx_users_meta_gin_'
const LOCK_NAME = 'users_meta_gin_index_sync'
const VALID_KEY = /^[a-zA-Z0-9_]+$/
const NUMERIC_TYPES = ['NUMBER', 'INTEGER', 'BIGINT', 'ARRAY[INTEGER]']

const isEnabled = () => String(process.env.USER_META_GIN_SEARCH_ENABLED).toLowerCase() === 'true'

const findFilterableEntityTypes = (filter = {}) =>
	database.EntityType.findAll({
		where: { status: 'ACTIVE', allow_filtering: true, model_names: { [Op.contains]: ['User'] }, ...filter },
		attributes: ['value', 'data_type'],
		raw: true,
	})

// Converts a filter value (often a string, from the query string) to the JSON values it may be stored as in meta
const toStoredValues = (value, dataType) => {
	if (NUMERIC_TYPES.includes(dataType)) {
		const number = Number(value)
		if (String(value).trim() === '' || !Number.isFinite(number)) return []
		// Also match numbers saved as text by mistake, e.g. "5"
		return [...new Set([number, String(number), String(value)])]
	}
	if (dataType === 'BOOLEAN') {
		const boolean = { true: true, false: false }[String(value).toLowerCase()]
		return boolean === undefined ? [] : [boolean]
	}
	if (dataType === 'JSON' || dataType === 'JSONB') return [value]
	return [String(value)]
}

/**
 * Condition matching users whose meta field equals, or (for arrays) contains, any of the values.
 * The left side must stay identical to the index expression, else Postgres will not use the index.
 */
const buildCondition = (key, value, dataType) => {
	const { sequelize } = database
	const conditions = [].concat(value).flatMap((item) =>
		toStoredValues(item, dataType).map((stored) => {
			const json = sequelize.escape(JSON.stringify(stored))
			return sequelize.literal(`("User"."meta"->'${key}') @> ${json}::jsonb`)
		})
	)

	// No usable value (empty list, or text for a number field) must match nobody, not everybody
	return conditions.length > 0 ? { [Op.or]: conditions } : sequelize.literal('FALSE')
}

/**
 * @returns {Map<string, string>} field -> data_type, for the requested fields that are filterable in this tenant
 */
const getFilterableFields = async (keys, tenantCode) => {
	const entityTypes = await findFilterableEntityTypes({ value: { [Op.in]: keys }, tenant_code: tenantCode })
	return new Map(entityTypes.map(({ value, data_type }) => [value, data_type]))
}

const indexName = (key) => {
	const hash = crypto.createHash('md5').update(key).digest('hex').slice(0, 8)
	return `${INDEX_PREFIX}${key.toLowerCase().slice(0, 30)}_${hash}`
}

const createAndDropIndexes = async (client) => {
	const { User } = database
	const tableName = User.tableName
	const columns = Object.keys(User.rawAttributes)

	// Indexes are per field name, so one index serves every tenant and organization
	const entityTypes = await findFilterableEntityTypes()
	const wanted = new Map(
		entityTypes
			.filter(({ value }) => VALID_KEY.test(value) && !columns.includes(value))
			.map(({ value }) => [indexName(value), value])
	)

	const { rows: existing } = await client.query(
		`SELECT c.relname AS name, i.indisvalid AS valid
		 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
		 WHERE i.indrelid = to_regclass($1) AND starts_with(c.relname, $2)`,
		[tableName, INDEX_PREFIX]
	)

	// Drop indexes of fields no longer filterable, and ones left invalid by an interrupted build
	for (const { name, valid } of existing) {
		if (wanted.has(name) && valid) wanted.delete(name)
		else await client.query(`DROP INDEX CONCURRENTLY IF EXISTS "${name}"`)
	}

	for (const [name, key] of wanted) {
		try {
			await client.query(
				`CREATE INDEX CONCURRENTLY IF NOT EXISTS "${name}" ON "${tableName}" USING gin ((meta->'${key}'))`
			)
			console.log(`Created GIN index ${name} for users.meta field ${key}`)
		} catch (error) {
			console.error(`Failed to create GIN index for users.meta field ${key}`, error)
		}
	}
}

// One connection for the whole sync: the advisory lock and statement_timeout belong to the session
const runSync = async () => {
	const { connectionManager } = database.sequelize
	const client = await connectionManager.getConnection({ type: 'write' })
	try {
		// try_ variant: a statement blocked waiting for the lock would stall CREATE INDEX CONCURRENTLY
		const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [LOCK_NAME])
		if (!rows[0].locked) return false
		try {
			await client.query('SET statement_timeout = 0') // building on a large table can take minutes
			await createAndDropIndexes(client)
		} finally {
			await client.query('RESET statement_timeout')
			await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_NAME])
		}
		return true
	} finally {
		connectionManager.releaseConnection(client)
	}
}

/**
 * Make the indexes match the current allow_filtering entity types. No-op when the feature is off.
 * The advisory lock stops two app instances from building or dropping the same index at once.
 */
const syncIndexes = async (attempts = 60, retryDelay = 5000) => {
	if (!isEnabled()) return
	try {
		for (let attempt = 0; attempt < attempts; attempt++) {
			if (await runSync()) return
			await new Promise((resolve) => setTimeout(resolve, retryDelay))
		}
		console.warn('users.meta GIN index sync skipped: another instance still holds the lock')
	} catch (error) {
		console.error('Error while syncing users.meta GIN indexes', error)
	}
}

module.exports = { isEnabled, buildCondition, getFilterableFields, syncIndexes }
