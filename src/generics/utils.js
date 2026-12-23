/**
 * name : utils.js
 * author : Aman
 * created-date : 07-Oct-2021
 * Description : Utils helper function.
 */

const bcryptJs = require('bcryptjs')
const fs = require('fs')
const jwt = require('jsonwebtoken')
const path = require('path')
const { RedisCache, InternalCache } = require('elevate-node-cache')
const md5 = require('md5')
const crypto = require('crypto')
const { v4: uuidv4 } = require('uuid')
const { elevateLog } = require('elevate-logger')
const logger = elevateLog.init()
const algorithm = 'aes-256-cbc'
const moment = require('moment-timezone')
const common = require('@constants/common')
const { cloudClient } = require('@configs/cloud-service')
const axios = require('axios')
const _ = require('lodash')

const generateToken = (tokenData, secretKey, expiresIn) => {
	return jwt.sign(tokenData, secretKey, { expiresIn })
}

const hashPassword = (password) => {
	const salt = bcryptJs.genSaltSync(10)
	let hashPassword = bcryptJs.hashSync(password, salt)
	return hashPassword
}

const comparePassword = (password1, password2) => {
	return bcryptJs.compareSync(password1, password2)
}

const clearFile = (filePath) => {
	fs.unlink(filePath, (err) => {
		if (err) logger.error(err)
	})
}

const composeEmailBody = (body, params) => {
	return body.replace(/{([^{}]*)}/g, (a, b) => {
		var r = params[b]
		return typeof r === 'string' || typeof r === 'number' ? r : a
	})
}

const getDownloadableUrl = async (filePath) => {
	let bucketName = process.env.CLOUD_STORAGE_BUCKETNAME
	let expiryInSeconds = parseInt(process.env.SIGNED_URL_EXPIRY_DURATION) || 300
	let updatedExpiryTime = convertExpiryTimeToSeconds(expiryInSeconds)
	let response = await cloudClient.getSignedUrl(bucketName, filePath, updatedExpiryTime, common.READ_ACCESS)
	return Array.isArray(response) ? response[0] : response
}

const getPublicDownloadableUrl = async (bucketName, filePath) => {
	let downloadableUrl = await cloudClient.getDownloadableUrl(bucketName, filePath)
	return downloadableUrl
}
const validateRoleAccess = (roles, requiredRoles) => {
	if (!roles || roles.length === 0) return false

	if (!Array.isArray(requiredRoles)) {
		requiredRoles = [requiredRoles]
	}

	return roles.some((role) => requiredRoles.includes(role.title))
}

const generateFileName = (name, extension) => {
	const currentDate = new Date()
	const fileExtensionWithTime = moment(currentDate).tz('Asia/Kolkata').format('YYYY_MM_DD_HH_mm') + extension
	return name + fileExtensionWithTime
}

const generateRedisConfigForQueue = () => {
	const parseURL = new URL(process.env.REDIS_HOST)
	return {
		connection: {
			host: parseURL.hostname,
			port: parseURL.port,
		},
	}
}
/**
 * md5 hash
 * @function
 * @name md5Hash
 * @returns {String} returns uuid.
 */

function md5Hash(value) {
	return md5(value)
}

function internalSet(key, value) {
	return InternalCache.setKey(key, value)
}
function internalGet(key) {
	return InternalCache.getKey(key)
}
function internalDel(key) {
	return InternalCache.delKey(key)
}

function redisSet(key, value, exp) {
	return RedisCache.setKey(key, value, exp)
}
function redisGet(key) {
	return RedisCache.getKey(key)
}
function redisDel(key) {
	return RedisCache.deleteKey(key)
}
function isNumeric(value) {
	return /^\d+$/.test(value)
}

function extractFilename(fileString) {
	const match = fileString.match(/([^/]+)(?=\.\w+$)/)
	return match ? match[0] : null
}

function extractDomainFromEmail(email) {
	return email.substring(email.lastIndexOf('@') + 1)
}

function generateCSVContent(data) {
	// If data is empty
	if (data.length === 0) {
		return 'No Data Found'
	}
	const headers = Object.keys(data[0])
	return [
		headers.join(','),
		...data.map((row) => headers.map((fieldName) => JSON.stringify(row[fieldName])).join(',')),
	].join('\n')
}

async function validateInput(input, validationData, modelName, skipValidation = false, tenantCode) {
	const errors = []
	for (const field of validationData) {
		if (!skipValidation) {
			if (field.required === true && !input.hasOwnProperty(field.value)) {
				errors.push({
					param: field.value,
					msg: `${field.value} is required but missing in the input data.`,
				})
			}
		}
		const fieldValue = input[field.value] // Get the value of the current field from the input data

		// Check if the field is not allowed for the current model and has a value
		if (modelName && !field.model_names.includes(modelName) && input[field.value]) {
			errors.push({
				param: field.value,
				msg: `${field.value} is not allowed for the ${modelName} model.`,
			})
		}

		function addError(field, value, dataType, message) {
			errors.push({
				param: field.value,
				msg: dataType ? `${value} is invalid for data type ${dataType}. ${message}` : message,
			})
		}

		if (fieldValue !== undefined) {
			// Check if the field value is defined in the input data
			const dataType = field.data_type // Get the data type of the field from validation data

			switch (dataType) {
				case 'ARRAY[STRING]':
					if (!Array.isArray(fieldValue)) {
						addError(field.value, fieldValue, dataType, 'Must be an array of strings')
					} else {
						if (fieldValue.length === 0 && field.required) {
							addError(field.value, fieldValue, dataType, 'Array cannot be empty')
						}
						const regex = field.regex ? new RegExp(field.regex) : null
						fieldValue.forEach((element) => {
							if (typeof element !== 'string') {
								addError(field.value, element, dataType, 'It should be a string')
							} else if (element === '' && field.required) {
								addError(field.value, element, dataType, 'Empty strings are not allowed')
							} else if (field.allow_custom_entities) {
								if (regex && !regex.test(element)) {
									addError(
										field.value,
										element,
										dataType,
										`Does not match the required pattern: ${field.regex}`
									)
								} else if (!regex && /[^A-Za-z0-9\s_]/.test(element)) {
									addError(
										field.value,
										element,
										dataType,
										'It should not contain special characters except underscore.'
									)
								}
							}
						})
					}
					break

				case 'STRING':
					if (typeof fieldValue !== 'string') {
						addError(field.value, fieldValue, dataType, 'It should be a string')
					} else if (fieldValue === '' && field.required) {
						addError(field.value, fieldValue, dataType, 'Empty strings are not allowed')
					} else if (field.allow_custom_entities) {
						const regex = field.regex ? new RegExp(field.regex) : null
						if (regex && !regex.test(fieldValue)) {
							addError(
								field.value,
								fieldValue,
								dataType,
								`Does not match the required pattern: ${field.regex}`
							)
						} else if (!field.regex && /[^A-Za-z0-9\s_]/.test(fieldValue)) {
							addError(
								field.value,
								fieldValue,
								dataType,
								'It should not contain special characters except underscore.'
							)
						}
					}
					break

				case 'NUMBER':
					console.log('Type of', typeof fieldValue)
					if (typeof fieldValue !== 'number') {
						addError(field.value, fieldValue, dataType, '')
					}
					break

				default:
					//isValid = false
					break
			}
		}

		if (
			!fieldValue ||
			field.allow_custom_entities === true ||
			field.has_entities === false ||
			field.external_entity_type === true
		) {
			if (field.external_entity_type && fieldValue !== undefined) {
				let verifyExternalEntityFlag = false
				if (field.data_type == 'ARRAY' || field.data_type == 'ARRAY[STRING]') {
					// for...of so every check finishes before validateInput returns its result
					for (const key of fieldValue) {
						verifyExternalEntityFlag = await verifyExternalEntity(key, field, tenantCode)
						if (!verifyExternalEntityFlag)
							addError(field, fieldValue, false, `'${key}' is an invalid ${field.value} entity!`)
					}
				} else {
					verifyExternalEntityFlag = await verifyExternalEntity(fieldValue, field, tenantCode)
					if (!verifyExternalEntityFlag)
						addError(field, fieldValue, false, `'${fieldValue}' is an invalid ${field.value} entity!`)
				}
			}
			continue // Skip validation if the field is not present in the input or allow_custom_entities is true
		}

		if (Array.isArray(fieldValue)) {
			// Check if the field value is an array
			for (const value of fieldValue) {
				if (!field.entities.some((entity) => entity.value === value)) {
					// Check if the value is a valid entity
					errors.push({
						param: field.value,
						msg: `${value} is not a valid entity.`,
					})
				}
			}
		} else if (!field.entities.some((entity) => entity.value === fieldValue)) {
			errors.push({
				param: field.value,
				msg: `${fieldValue} is not a valid entity.`,
			})
		}
	}

	if (errors.length === 0) {
		return {
			success: true,
			message: 'Validation successful',
		}
	}

	return {
		success: false,
		errors: errors,
	}
}

const entityTypeMapGenerator = (entityTypeData) => {
	try {
		const entityTypeMap = new Map()
		entityTypeData.forEach((entityType) => {
			const labelsMap = new Map()
			const entities = entityType.entities.map((entity) => {
				labelsMap.set(entity.value, entity.label)
				return entity.value
			})
			if (!entityTypeMap.has(entityType.value)) {
				const entityMap = new Map()
				entityMap.set('allow_custom_entities', entityType.allow_custom_entities)
				entityMap.set('entities', new Set(entities))
				entityMap.set('labels', labelsMap)
				entityMap.set('external_entity_type', entityType.external_entity_type)
				entityTypeMap.set(entityType.value, entityMap)
			}
		})
		return entityTypeMap
	} catch (err) {
		console.log(err)
	}
}

function restructureBody(requestBody, entityData, allowedKeys) {
	try {
		const entityTypeMap = entityTypeMapGenerator(entityData)
		const doesAffectedFieldsExist = Object.keys(requestBody).some((element) => entityTypeMap.has(element))
		if (!doesAffectedFieldsExist) return requestBody
		requestBody.custom_entity_text = {}
		if (!requestBody.meta) requestBody.meta = {}
		for (const currentFieldName in requestBody) {
			const [currentFieldValue, isFieldValueAnArray] = Array.isArray(requestBody[currentFieldName])
				? [[...requestBody[currentFieldName]], true] //If the requestBody[currentFieldName] is array, make a copy in currentFieldValue than a reference
				: [requestBody[currentFieldName], false]
			const entityType = entityTypeMap.get(currentFieldName)
			if (entityType && entityType.get('allow_custom_entities')) {
				if (isFieldValueAnArray) {
					requestBody[currentFieldName] = []
					const recognizedEntities = []
					const customEntities = []
					// this array can hold values for external entity types
					const externalEntities = []
					for (const value of currentFieldValue) {
						if (entityType.get('entities').has(value)) recognizedEntities.push(value)
						else if (entityType.get('external_entity_type')) externalEntities.push(value)
						else customEntities.push({ value: 'other', label: value })
					}
					if (recognizedEntities.length > 0)
						if (allowedKeys.includes(currentFieldName)) requestBody[currentFieldName] = recognizedEntities
						else requestBody.meta[currentFieldName] = recognizedEntities
					if (customEntities.length > 0) {
						requestBody[currentFieldName].push('other') //This should cause error at DB write
						requestBody.custom_entity_text[currentFieldName] = customEntities
					}
					// If external entities are passed store it in meta
					if (externalEntities.length > 0) {
						requestBody.meta[currentFieldName] = externalEntities
					}
				} else {
					if (!entityType.get('entities').has(currentFieldValue)) {
						if (!entityType.get('external_entity_type')) {
							requestBody.custom_entity_text[currentFieldName] = {
								value: 'other',
								label: currentFieldValue,
							}
						}

						if (allowedKeys.includes(currentFieldName)) {
							requestBody[currentFieldName] = 'other' //This should cause error at DB write
						} else {
							// if entity type is external meta should store current field value else 'other'
							entityType.get('external_entity_type')
								? (requestBody.meta[currentFieldName] = currentFieldValue)
								: (requestBody.meta[currentFieldName] = 'other')
						}
					} else if (!allowedKeys.includes(currentFieldName))
						requestBody.meta[currentFieldName] = currentFieldValue
				}
			}
			if (entityType && !entityType.get('allow_custom_entities') && !entityType.get('has_entities')) {
				// check allow = false has entiy false
				if (!allowedKeys.includes(currentFieldName))
					requestBody.meta[currentFieldName] = requestBody[currentFieldName]
			}
		}
		if (Object.keys(requestBody.meta).length === 0) requestBody.meta = null
		if (Object.keys(requestBody.custom_entity_text).length === 0) requestBody.custom_entity_text = null
		return requestBody
	} catch (error) {
		console.error(error)
	}
}

const verifyExternalEntity = async (fieldValue, matchedEntity, tenantCode) => {
	let filterData = {}
	const externalBaseUrl =
		process.env?.[`${matchedEntity.meta.service.toUpperCase()}_BASE_URL`] ||
		process.env?.[`${matchedEntity.meta.service.replace(/-/g, '_').toUpperCase()}_BASE_URL`]
	const url = constructUrl(externalBaseUrl, matchedEntity.meta.endPoint)
	const projection = ['_id', 'entityType']
	filterData['_id'] = fieldValue
	filterData['tenantId'] = tenantCode
	let result = {}
	try {
		result = await axios.post(
			url,
			{
				query: filterData,
				projection: projection,
			},
			{
				headers: {
					'Content-Type': 'application/json',
					'internal-access-token': process.env.INTERNAL_ACCESS_TOKEN,
				},
			}
		)
		const found = result?.data?.result?.[0]
		// meta.externalEntityType: the type name used by the external service, when it differs from this entity type's value
		const expectedType = matchedEntity.meta?.externalEntityType || matchedEntity.value
		const isValid = found?._id === fieldValue && found?.entityType == expectedType
		if (!isValid)
			console.warn(
				`External entity check failed for ${matchedEntity.value} (expected type '${expectedType}'): id=${fieldValue} tenant=${tenantCode} ` +
					`url=${url} found=${found ? `entityType '${found.entityType}'` : 'nothing'}`
			)
		return isValid
	} catch (error) {
		console.error(
			`External entity check errored for ${matchedEntity.value}: id=${fieldValue} url=${url} ` +
				`status=${error?.response?.status} message=${error?.message}`
		)
		return false
	}
}

// Construct a new URL by joining base url and end point
const constructUrl = (externalBaseUrl, endPoint) => {
	// Handle null, undefined, or empty inputs
	if (!externalBaseUrl || !endPoint) {
		return externalBaseUrl || endPoint || ''
	}

	// Remove trailing slashes from base URL and leading slashes from endpoint
	const normalizedBase = externalBaseUrl.replace(/\/+$/, '')
	const normalizedEndPoint = endPoint.replace(/^\/+/, '')

	// Join with a single slash
	return `${normalizedBase}/${normalizedEndPoint}`
}

async function processDbResponse(responseBody, entityType) {
	if (responseBody.meta) {
		let externalFetchPromise = []
		entityType.forEach(async (entity) => {
			const entityTypeValue = entity.value
			if (responseBody?.meta?.hasOwnProperty(entityTypeValue)) {
				// Move the key from responseBody.meta to responseBody root level -> should happen only if entity type is not external
				if (!entity.external_entity_type) {
					// Move the key from responseBody.meta to responseBody root level
					responseBody[entityTypeValue] = responseBody.meta[entityTypeValue]
					// Delete the key from responseBody.meta
					delete responseBody.meta[entityTypeValue]
				} else {
					const externalBaseUrl =
						process.env?.[`${entity.meta.service.toUpperCase()}_BASE_URL`] ||
						process.env?.[`${entity.meta.service.replace(/-/g, '_').toUpperCase()}_BASE_URL`]
					const url = constructUrl(externalBaseUrl, entity.meta.endPoint)
					const projection = ['_id', 'metaInformation.name', 'metaInformation.externalId']
					if (_.isArray(responseBody.meta[entityTypeValue])) {
						for (entity of responseBody.meta[entityTypeValue]) {
							const filterData = {
								_id: entity,
								tenantId: responseBody.tenant_code,
							}

							externalFetchPromise.push(
								postWithRetry(
									url,
									{
										query: filterData,
										projection: projection,
									},
									{
										headers: {
											'Content-Type': 'application/json',
											'internal-access-token': process.env.INTERNAL_ACCESS_TOKEN,
										},
									}
								)
							)
						}
					} else {
						const filterData = {
							_id: responseBody.meta[entityTypeValue],
							tenantId: responseBody.tenant_code,
						}
						externalFetchPromise.push(
							postWithRetry(
								url,
								{
									query: filterData,
									projection: projection,
								},
								{
									headers: {
										'Content-Type': 'application/json',
										'internal-access-token': process.env.INTERNAL_ACCESS_TOKEN,
									},
								}
							)
						)
					}
				}
			}
		})

		if (externalFetchPromise.length > 0) {
			const externalFetchResponse = await Promise.all(
				externalFetchPromise.map((promise) =>
					promise.catch((err) => {
						console.error('Entity fetch API request failed:', err.message)
						return {} // Return empty object on error
					})
				)
			)

			const parseResponse = externalFetchResponse.map((response, index) => {
				// Check if response is empty object (from failed request)
				if (!response || Object.keys(response).length === 0) {
					console.warn(`Empty or no response at index ${index}`)
					return {}
				}

				// Check if response.data exists
				if (!response.data) {
					console.warn(`No data in response at index ${index}`)
					return {}
				}

				// Check if result array exists and has data
				if (
					!response.data.result ||
					!Array.isArray(response.data.result) ||
					response.data.result.length === 0
				) {
					console.warn(`No result array or empty result at index ${index}`)
					return {}
				}

				return response.data.result[0]
			})
			entityType.forEach((entity) => {
				const entityTypeValue = entity.value
				if (!entity.external_entity_type || !responseBody?.meta?.hasOwnProperty(entityTypeValue)) return

				const toEntityObject = (fetched) => ({
					value: fetched['_id'],
					label: fetched.metaInformation.name,
					externalId: fetched.metaInformation.externalId,
				})

				if (_.isArray(responseBody.meta[entityTypeValue])) {
					// Assign (not push) so repeated processing can never duplicate entries
					responseBody[entityTypeValue] = responseBody.meta[entityTypeValue]
						.map((id) => parseResponse.find((fetched) => fetched._id == id))
						.filter((fetched) => fetched && Object.keys(fetched).length > 0)
						.map(toEntityObject)
				} else {
					const findEntity =
						parseResponse.find((fetched) => fetched._id == responseBody.meta[entityTypeValue]) || {}
					responseBody[entityTypeValue] = Object.keys(findEntity).length > 0 ? toEntityObject(findEntity) : {}
				}
			})
		}
	}

	const output = { ...responseBody } // Create a copy of the responseBody object

	for (const key in output) {
		if (entityType.some((entity) => entity.value.toLowerCase() === key.toLowerCase()) && output[key] !== null) {
			const matchingEntity = entityType.find((entity) => entity.value.toLowerCase() === key.toLocaleLowerCase())
			const matchingValues = matchingEntity.entities
				.filter((entity) => (Array.isArray(output[key]) ? output[key].includes(entity.value) : true))
				.map((entity) => ({
					value: entity.value,
					label: entity.label,
				}))
			if (matchingValues.length > 0)
				output[key] = Array.isArray(output[key])
					? matchingValues
					: matchingValues.find((entity) => entity.value === output[key])
			else if (Array.isArray(output[key])) output[key] = output[key].filter((item) => item.value && item.label)
		}

		if (output.meta && output.meta[key] && entityType.some((entity) => entity.value === output.meta[key].value)) {
			const matchingEntity = entityType.find((entity) => entity.value === output.meta[key].value)
			output.meta[key] = {
				value: matchingEntity.value,
				label: matchingEntity.label,
			}
		}
	}

	const data = output

	// Merge "custom_entity_text" into the respective arrays
	for (const key in data.custom_entity_text) {
		if (Array.isArray(data[key])) data[key] = [...data[key], ...data.custom_entity_text[key]]
		else data[key] = data.custom_entity_text[key]
	}
	delete data.custom_entity_text
	return data
}

async function processMetaWithNames(meta, entityType, tenantCode) {
	let responseBody = {}
	let externalFetchPromise = []
	entityType.forEach(async (entity) => {
		const entityTypeValue = entity.value
		meta[entityTypeValue] =
			meta?.hasOwnProperty(entityTypeValue) && entity.data_type == 'ARRAY'
				? meta[entityTypeValue].split(',').map((val) => val.trim())
				: meta[entityTypeValue]

		if (meta?.hasOwnProperty(entityTypeValue)) {
			// Move the key from meta to root level -> should happen only if entity type is not external
			if (!entity.external_entity_type) {
				// Move the key from meta to responseBody root level
				responseBody[entityTypeValue] = meta[entityTypeValue]
			} else {
				const externalBaseUrl =
					process.env?.[`${entity.meta.service.toUpperCase()}_BASE_URL`] ||
					process.env?.[`${entity.meta.service.replace(/-/g, '_').toUpperCase()}_BASE_URL`]
				const url = constructUrl(externalBaseUrl, entity.meta.endPoint)
				const projection = ['_id', 'metaInformation.name']
				if (_.isArray(meta[entityTypeValue])) {
					for (entity of meta[entityTypeValue]) {
						let filterData = {}
						filterData['metaInformation.name'] = entity
						filterData['tenantId'] = tenantCode

						externalFetchPromise.push(
							axios.post(
								url,
								{
									query: filterData,
									projection: projection,
								},
								{
									headers: {
										'Content-Type': 'application/json',
										'internal-access-token': process.env.INTERNAL_ACCESS_TOKEN,
									},
								}
							)
						)
					}
				} else {
					let filterData = {}
					filterData['metaInformation.name'] = meta[entityTypeValue]
					filterData['tenantId'] = tenantCode

					externalFetchPromise.push(
						axios.post(
							url,
							{
								query: filterData,
								projection: projection,
							},
							{
								headers: {
									'Content-Type': 'application/json',
									'internal-access-token': process.env.INTERNAL_ACCESS_TOKEN,
								},
							}
						)
					)
				}
			}
		}
	})

	if (externalFetchPromise.length > 0) {
		const externalFetchResponse = await Promise.all(
			externalFetchPromise.map((promise) =>
				promise.catch((err) => {
					console.error('Entity fetch API request failed:', err.message)
					return {} // Return empty object on error
				})
			)
		)

		const parseResponse = externalFetchResponse.map((response, index) => {
			// Check if response is empty object (from failed request)
			if (!response || Object.keys(response).length === 0) {
				console.warn(`Empty or no response at index ${index}`)
				return {}
			}

			// Check if response.data exists
			if (!response.data) {
				console.warn(`No data in response at index ${index}`)
				return {}
			}

			// Check if result array exists and has data
			if (!response.data.result || !Array.isArray(response.data.result) || response.data.result.length === 0) {
				console.warn(`No result array or empty result at index ${index}`)
				return {}
			}

			return response.data.result[0]
		})
		entityType.forEach(async (entity) => {
			const entityTypeValue = entity.value
			if (meta?.hasOwnProperty(entityTypeValue)) {
				entityType.forEach((entity) => {
					const entityTypeValue = entity.value
					if (meta?.hasOwnProperty(entityTypeValue)) {
						// Move the key from responseBody.meta to responseBody root level -> should happen only if entity type is not external
						if (entity.external_entity_type) {
							if (_.isArray(meta[entityTypeValue])) {
								for (entity of meta[entityTypeValue]) {
									const findEntity =
										parseResponse.find((fetched) => fetched.metaInformation.name == entity) || {}
									if (findEntity && Object.keys(findEntity).length > 0) {
										if (
											responseBody[entityTypeValue] &&
											Array.isArray(responseBody[entityTypeValue])
										) {
											// Push to existing array
											if (!responseBody[entityTypeValue].includes(findEntity['_id'])) {
												responseBody[entityTypeValue].push(findEntity['_id'])
											}
										} else {
											// Create new array with the value
											responseBody[entityTypeValue] = [findEntity['_id']]
										}
									}
								}
							} else {
								const findEntity =
									parseResponse.find(
										(fetched) => fetched.metaInformation.name == meta[entityTypeValue]
									) || {}

								if (findEntity && Object.keys(findEntity).length > 0) {
									responseBody[entityTypeValue] = findEntity['_id']
								} else {
									responseBody[entityTypeValue] = ''
								}
							}
						}
					}
				})
			}
		})
	}

	return responseBody
}

async function fetchAndMapAllExternalEntities(entities, service, endPoint, tenantCode) {
	let responseBody = {}
	const externalBaseUrl =
		process.env?.[`${service.toUpperCase()}_BASE_URL`] ||
		process.env?.[`${service.replace(/-/g, '_').toUpperCase()}_BASE_URL`]
	const url = constructUrl(externalBaseUrl, endPoint)
	const projection = ['_id', 'metaInformation.name', 'metaInformation.externalId', 'entityType']
	let data = []

	await axios({
		method: 'post',
		url,
		headers: {
			'content-type': 'application/json',
			'internal-access-token': process.env.INTERNAL_ACCESS_TOKEN,
		},
		data: {
			query: {
				'metaInformation.externalId': {
					$in: entities, // Dynamically pass the array here
				},
				tenantId: tenantCode,
			},
			projection,
		},
	})
		.then((response) => {
			data = response?.data?.result || []
		})
		.catch((error) => {
			console.error(error)
		})

	responseBody = data.reduce((acc, { _id, entityType, metaInformation }) => {
		const normalize = (s) => (s ?? '').toString().replace(/\s+/g, '').toLowerCase()
		const namePart = normalize(metaInformation?.externalId)
		const typePart = normalize(entityType)
		if (!namePart || !typePart) return acc
		const key = `${namePart}${typePart}`
		if (key) {
			acc[key] = { _id, name: metaInformation?.name, entityType, externalId: metaInformation.externalId }
		}
		return acc
	}, {})
	return responseBody
}

function removeParentEntityTypes(data) {
	const parentIds = data.filter((item) => item.parent_id !== null).map((item) => item.parent_id)
	return data.filter((item) => !parentIds.includes(item.id))
}

const removeDefaultOrgEntityTypes = (entityTypes, orgId) => {
	const entityTypeMap = new Map()
	entityTypes.forEach((entityType) => {
		if (!entityTypeMap.has(entityType.value)) entityTypeMap.set(entityType.value, entityType)
		else if (entityType.organization_id === orgId) entityTypeMap.set(entityType.value, entityType)
	})
	return Array.from(entityTypeMap.values())
}

function isValidEmail(email) {
	const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
	return emailRegex.test(email)
}

function isValidName(name) {
	const nameRegex = /^[A-Za-z\s'-]+$/
	return nameRegex.test(name)
}
function isValidAction(action) {
	if (action.toUpperCase() == common.TYPE_INVITE || action.toUpperCase() == common.TYPE_UPLOAD) return true
	return false
}
const generateWhereClause = (tableName) => {
	let whereClause = ''

	switch (tableName) {
		case 'users':
			whereClause = `deleted_at IS NULL AND status = 'ACTIVE'`
			break

		default:
			whereClause = 'deleted_at IS NULL'
	}

	return whereClause
}

const getRoleTitlesFromId = (roleIds = [], roleList = []) => {
	return roleIds.map((roleId) => {
		const role = roleList.find((r) => r.id === roleId)
		return role ? role.title : null
	})
}

const convertDurationToSeconds = (duration) => {
	const timeUnits = {
		s: 1,
		m: 60,
		h: 3600,
		d: 86400,
	}

	const match = /^(\d*\.?\d*)([smhd])$/.exec(duration)
	if (!match) {
		throw new Error('Invalid duration format')
	}

	const value = parseFloat(match[1])
	const unit = match[2]

	if (!(unit in timeUnits)) {
		throw new Error('Invalid duration unit')
	}

	return value * timeUnits[unit]
}

function deleteKeysFromObject(obj, keys) {
	keys.forEach((key) => {
		delete obj[key]
	})

	return obj
}

function convertExpiryTimeToSeconds(expiryTime) {
	expiryTime = String(expiryTime)
	const match = expiryTime.match(/^(\d+)([m]?)$/)
	if (match) {
		const value = parseInt(match[1], 10) // Numeric value
		const unit = match[2]
		if (unit === 'm') {
			return Math.floor(value / 60)
		} else {
			return value
		}
	}
}
// Add this to your utils.js file or create it inline
function generateRandomPassword() {
	const length = 10
	const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*'
	let password = ''
	for (let i = 0; i < length; i++) {
		const randomIndex = Math.floor(Math.random() * charset.length)
		password += charset[randomIndex]
	}
	return password
}

function isValidPassword(password) {
	const regex = new RegExp(process.env.PASSWORD_POLICY_REGEX)
	return typeof password === 'string' && password.trim() !== '' && !/\s/.test(password) && regex.test(password)
}

function setRoleLabelsByLanguage(roles, language) {
	roles.map((roles) => {
		if (roles.translations) {
			const roleTranslation = roles.translations[language] || roles.translations['en']
			roles.label = roleTranslation?.title || roles.title
		}
		delete roles.translations
		return roles
	})
}

/**
 * parse domain
 * @method
 * @name parseDomain
 * @param {string} domain - complete Domain / sub-domain
 * @returns {string} - cleaned up domain / sub-domain without any trailing forward slashes and protocols mentioned
 */
function parseDomain(domain) {
	// Ensure the input is a string and not empty
	if (typeof domain !== 'string' || domain.trim() === '') {
		return ''
	}

	// Remove protocol (http://, https://, etc.) using regex
	let cleanedDomain = domain.replace(/^https?:\/\//i, '')

	// Remove trailing slashes
	cleanedDomain = cleanedDomain.replace(/\/+$/, '')

	return cleanedDomain
}

function generateSecureOTP(length = 6) {
	// Generate cryptographically strong random bytes
	const randomBytes = crypto.randomBytes(length)

	// Convert to a number string of specified length
	let otp = ''
	for (let i = 0; i < length; i++) {
		// Use modulo 10 to get a digit (0-9) from each byte
		otp += (randomBytes[i] % 10).toString()
	}

	// Ensure first digit isn't 0 for consistent length
	if (otp[0] === '0') {
		otp = ((parseInt(otp[0]) + 1) % 10).toString() + otp.substring(1)
	}

	return parseInt(otp)
}

/**
 * parse Meta Data
 * @method
 * @name parseMetaData
 * @param {Object} meta - Meta Data with ids from external source
 * {
 * "state" : "mongoId",
 * "district" : "mongoId",
 * }
 * @param {Object} prunedEntities - pruned entities to identify entities
 * @param {Object} feederData - data to replace value
 * @returns {string} - return meta data.
 * {
 * "state" : {
 * 			"id" :	"mongoId",
 * 			"name" : "name",
 * 			"externalId" : "externalId"
 * 			},
 * "district" : {
 * 			"id" :	"mongoId",
 * 			"name" : "name",
 * 			"externalId" : "externalId"
 * 			},
 * }
 */

function parseMetaData(meta = {}, prunedEntities, feederData) {
	let metaData = {}

	if (Object.keys(meta).length > 0) {
		// get id function identifies id from the input data
		const getId = (value) => value?.id ?? value?._id ?? value
		// parse the input to name , id , external id format
		const parseFind = (value) => {
			return {
				name: value?.name || value?.label,
				id: value?._id || value?.id || value?.value,
				externalId: value?.externalId,
			}
		}

		Object.keys(meta).forEach((metaKey) => {
			// find the entity type from the entities array with the value of the entity
			const findEntity = prunedEntities.find((entity) => entity.value == metaKey)
			// check the data type of the entity to loop in Array type entities
			if (findEntity && (findEntity?.data_type == 'ARRAY' || findEntity?.data_type == 'ARRAY[STRING]')) {
				metaData[metaKey] = meta?.[metaKey].map((entity) => {
					const id = getId(entity) // get the id from the input
					const find = Object.values(feederData).find(
						(obj) => obj?._id === id || obj?.id === id || obj?.value === id
					) // find the object from with given id the feeder data.
					return parseFind(find) // parse the response in desired format
				})
			} else {
				const id = getId(meta?.[metaKey]) // get the id from the input
				const find = Object.values(feederData).find(
					(obj) => obj?._id === id || obj?.id === id || obj?.value === id
				) // find the object from with given id the feeder data.
				metaData[metaKey] = parseFind(find) // parse the response in desired format
			}
		})
	}
	return metaData
}

/**
 * parse Meta Data (V2)
 * Same as parseMetaData, with fixes:
 *  - non-external entities (dob, national_id, ...) are kept as-is
 *  - feederData is flattened one level so entity objects nested inside
 *    arrays (e.g. work_provinces: [{ value, label, externalId }]) can be found
 *  - if an id is not found in feederData, the original value is kept
 *    instead of being replaced by an empty object
 * @param {Object} meta - Meta Data with ids from external source
 * @param {Array} prunedEntities - pruned entities to identify entities
 * @param {Object} feederData - data to replace value
 * @returns {Object} - parsed meta data
 */
function parseMetaDataV2(meta = {}, prunedEntities = [], feederData = {}) {
	const metaData = {}
	if (!meta || Object.keys(meta).length === 0) return metaData

	const getId = (value) => value?.id ?? value?._id ?? value?.value ?? value
	const parseFind = (value) => ({
		name: value?.name || value?.label,
		id: value?._id || value?.id || value?.value,
		externalId: value?.externalId,
	})

	// flatten feeder data one level: arrays are expanded, other values kept
	const feederPool = Object.values(feederData || {})
		.flatMap((v) => (Array.isArray(v) ? v : [v]))
		.filter((v) => v && typeof v === 'object')

	const findInFeeder = (id) => feederPool.find((obj) => obj?._id === id || obj?.id === id || obj?.value === id)

	const resolve = (entity) => {
		const find = findInFeeder(getId(entity))
		return find ? parseFind(find) : entity
	}

	Object.keys(meta).forEach((metaKey) => {
		const findEntity = prunedEntities.find((entity) => entity.value == metaKey)

		// not an external entity: keep value untouched
		if (!findEntity || !findEntity.external_entity_type) {
			metaData[metaKey] = meta[metaKey]
			return
		}

		if (findEntity.data_type == 'ARRAY' || findEntity.data_type == 'ARRAY[STRING]') {
			metaData[metaKey] = (Array.isArray(meta[metaKey]) ? meta[metaKey] : []).map(resolve)
		} else {
			metaData[metaKey] = resolve(meta[metaKey])
		}
	})

	return metaData
}

/**
 * axios.post with a retry for transient socket errors (e.g. EPIPE / ECONNRESET
 * caused by reusing a keep-alive socket the server already closed).
 */
async function postWithRetry(url, body, config, retries = 2) {
	const transient = ['EPIPE', 'ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED']
	for (let attempt = 0; ; attempt++) {
		try {
			return await axios.post(url, body, config)
		} catch (err) {
			if (attempt >= retries || !transient.includes(err?.code)) throw err
		}
	}
}

//Generate a random UUID
function generateUUID() {
	return uuidv4()
}

/**
 * Construct URL
 * @method
 * @name appendParamsToUrl
 * @param {string} host - host api url
 * @param {Object} params - object of params and values
 * @returns {string} - cleaned up url
 */
function appendParamsToUrl(host, params) {
	// Create URL object from host string
	const url = new URL(host)

	// Get existing search parameters
	const searchParams = url.searchParams

	// Append new parameters
	Object.entries(params).forEach(([key, value]) => {
		searchParams.append(key, value)
	})

	return url.toString()
}

/**
 * Compare object and get the updated value with old value
 * @method
 * @name extractUpdatedValues
 * @param {Object} oldData - Data before update
 * @param {Object} newData - Data after update
 * @param {Object} updateData - reqBody data
 * @returns {Array<{fieldName:string, oldValue:any, newValue:any}>}
 */

function extractUpdatedValues(oldData = {}, newData = {}, updateData = {}) {
	const changes = []

	for (const key of Object.keys(updateData)) {
		let oldValue = oldData[key]
		let newValue = newData[key]
		let fieldName = key
		// Compare only if key exists in updateData
		if (!_.isEqual(oldValue, newValue)) {
			changes.push({ fieldName, oldValue, newValue })
		}
	}

	return changes
}

function flattenLeafPaths(obj, prefix = '') {
	const out = []
	for (const [k, v] of Object.entries(obj || {})) {
		const path = prefix ? `${prefix}.${k}` : k
		if (v && typeof v === 'object' && !Array.isArray(v)) out.push(...flattenLeafPaths(v, path))
		else out.push(path)
	}
	return out
}

function extractDelta(oldData = {}, newData = {}, updateData) {
	const delta = {}
	const paths =
		updateData && Object.keys(updateData).length ? flattenLeafPaths(updateData) : flattenLeafPaths(newData) // fallback to full compare

	for (const p of paths) {
		const oldVal = _.get(oldData, p)
		const newVal = _.get(newData, p)
		if (!_.isEqual(oldVal, newVal)) _.set(delta, p, newVal)
	}
	return delta
}

module.exports = {
	generateToken,
	hashPassword,
	comparePassword,
	clearFile,
	composeEmailBody,
	getDownloadableUrl,
	md5Hash,
	validateRoleAccess,
	generateFileName,
	generateRedisConfigForQueue,
	internalSet: internalSet,
	internalDel: internalDel,
	internalGet: internalGet,
	redisSet: redisSet,
	redisGet: redisGet,
	redisDel: redisDel,
	isNumeric: isNumeric,
	extractFilename: extractFilename,
	extractDomainFromEmail: extractDomainFromEmail,
	generateCSVContent: generateCSVContent,
	processDbResponse,
	restructureBody,
	validateInput,
	removeParentEntityTypes,
	removeDefaultOrgEntityTypes,
	isValidEmail,
	isValidName,
	generateWhereClause,
	getRoleTitlesFromId,
	convertDurationToSeconds,
	getPublicDownloadableUrl,
	deleteKeysFromObject,
	convertExpiryTimeToSeconds,
	generateRandomPassword,
	isValidPassword,
	setRoleLabelsByLanguage,
	parseDomain,
	generateSecureOTP,
	constructUrl,
	processMetaWithNames,
	fetchAndMapAllExternalEntities,
	generateUUID,
	isValidAction,
	appendParamsToUrl,
	parseMetaData,
	parseMetaDataV2,
	extractUpdatedValues,
	extractDelta,
}
