/**
 * @module entities
 * @description Barrel re-export for the 7 managed entity schemas, registry, counts, CRUD queries, and workbench helpers.
 */

export {
  campaignSchema,
  flowLandingPoolSchema,
  flowOfferPoolSchema,
  flowRowsSchema,
  flowSchema,
  flowSchemaRow,
  offerSchema,
} from "./entities/schemas-traffic";

export {
  domainSchema,
  groupSchema,
  landingSchema,
  monitoringTaskSchema,
  networkSchema,
  sourceSchema,
} from "./entities/schemas-infra";

export {
  ENTITIES,
  ENTITY_NAMES,
  getEntity,
  type EntityDef,
  type EntityName,
  type EntityQuery,
} from "./entities/registry";

export {
  campaignFlowCountsQuery,
  nonNegativeCount,
  readCampaignFlowCounts,
  readDomainCampaignCounts,
  readFlowCampaignLinks,
  readLandingOfferCounts,
  serializeEntityRow,
  serializeEntityRows,
} from "./entities/counts";

export {
  archiveEntity,
  countArchived,
  countEntityFiltered,
  getEntityById,
  insertEntity,
  listArchived,
  listEntity,
  listEntityPaged,
  purgeAllArchived,
  purgeEntity,
  purgeExpired,
  restoreEntity,
  sortableColumns,
  updateEntity,
  type EntityListFilter,
} from "./entities/queries";

export {
  workbenchEntityExists,
  workbenchEntityFilter,
  workbenchEntityIds,
  workbenchEntityMembership,
  workbenchEntityPage,
  workbenchEntityRows,
  type WorkbenchEntityFilter,
  type WorkbenchEntityName,
} from "./entities/workbench";
