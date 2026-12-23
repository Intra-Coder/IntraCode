import { listRunTroubles } from "./run-troubles";
import { listSkillUsage } from "./skills";
import {
  closeCiExperiment,
  getOpenCiExperiment,
  listCiExperiments,
  openCiExperiment,
} from "./ci-experiments";
import {
  addPrice,
  getCostReport,
  getDeliveryEvidence,
  listPrices,
} from "./costs";
import {
  addSpecTurn,
  approveSpec,
  createSpec,
  getSpec,
  listSpecs,
  setSpecIssue,
  setSpecMission,
  setSpecTurnRun,
} from "./specs";
import { cancelRun, redirectRun, requestRework } from "./run-control";
import {
  getRunnerStart,
  listFactorySettingChanges,
  listProjectVariables,
  recordFactorySettingChange,
  removeProjectVariable,
  setProjectVariable,
} from "./settings";
import {
  authorizeSecretUse,
  finishSecretUse,
  grantVaultSecret,
  listGrantedSecrets,
  listVaultSecrets,
  listVaultUses,
  listVaultValuesToReseal,
  resealVaultSecret,
  retireVaultSecret,
  revokeVaultGrant,
  saveVaultSecret,
} from "./vault";
import { answerChoice, listChoices, recordChoices } from "./choices";
import {
  createDispatcherTurn,
  decideDispatcherCommand,
  endDispatcherTurn,
  finishDispatcherCommand,
  listDispatcherTurns,
} from "./dispatcher";
import {
  addQaExecution,
  createQaAssessment,
  getQaAssessment,
  getQaFile,
  listQaAssessments,
  listQaRegressions,
  saveQaRegression,
  saveQaReport,
  updateQaAssessment,
} from "./qa";
import {
  getWorkGraph,
  listOpenIssueBlockers,
  setWorkCompletion,
  setWorkDependency,
  syncIssueWork,
} from "./work-graph";
import {
  createAccessToken,
  getAccessToken,
  listAccessTokens,
  revokeAccessToken,
} from "./access-tokens";
import { Pool } from "pg";
import { reserveAttempt } from "./attempt-reservation";
import { listAttemptUsage, recordAttemptUsage } from "./attempt-usage";
import {
  listOutstandingCapacityReservations,
  releaseTerminalCapacityReservations,
} from "./capacity";
import {
  createDecisionDefinition,
  createDecisionEvaluation,
  createDecisionObservation,
  createHistoricalCaseSet,
  getDecisionDefinition,
  getDecisionEvaluation,
  getDecisionObservation,
  getHistoricalCaseSet,
  listDecisionDefinitions,
  listDecisionEvaluations,
  listDecisionObservations,
  listHistoricalCaseSets,
  markDecisionDefinitionUsed,
  recordDecisionObservationAgreement,
  recordDecisionObservationEvaluation,
  recordDecisionObservationOutcome,
} from "./decision-records";
import { acceptHumanResponse } from "./human-response";
import {
  finishRunIntegrationIntent,
  listPendingIntegrationCleanups,
  markRunIntegrationIntentCleanupCompleted,
  setRunIntegrationIntentWorkspace,
} from "./integration-intents";
import {
  acceptRunEnvironmentPublication,
  acceptRunIntegration,
  createRunIntegrationIntent,
  getRunEnvironmentPublicationForRun,
  getRunIntegrationForRun,
  getRunIntegrationIntent,
  listProofs,
  listRunEnvironmentPublications,
  listRunIntegrationIntents,
  listRunIntegrations,
  listRunProofs,
} from "./integration-records";
import {
  createMetricDefinition,
  getConsumptionObservation,
  getCostPerAcceptedDeliveryMetrics,
  getDeliveryFlowMetrics,
  getMetricDefinition,
  getMetricSnapshot,
  getReliabilityMetrics,
  listMetricDefinitions,
  listMetricSnapshots,
  recordMetricSnapshot,
} from "./metric-records";
import { createMission, getMission, listMissions } from "./missions";
import {
  getOperation,
  getOperationResolution,
  listAllOperations,
  listOperationResolutions,
  listOperations,
  listSelfMaintenanceDecisionOperations,
  recordOperation,
  recordOperationResolution,
  recordSelfMaintenanceDecision,
} from "./operation-records";
import {
  clearProjectDecisionActivation,
  clearProjectDecisionObservation,
  getProject,
  listProjects,
  observeProjectBase,
  setProjectDecisionActivation,
  setProjectDecisionObservation,
  upsertProject,
} from "./projects";
import {
  claimReviewPublication,
  getBlockedCommentPublication,
  getDecompositionPublication,
  getReviewPublication,
  getRunPublication,
  getSlice,
  listReviewPublications,
  listRunPublications,
  listSlices,
  markSliceLinked,
  saveBlockedCommentPublication,
  saveDecompositionPublication,
  saveReviewPublication,
  saveRunPublication,
  setSliceGitHubIssue,
} from "./publications";
import {
  applyImplementationPauseOperation,
  getQueueRegime,
  getStatusSummary,
  listQueueRegimes,
  listRunQueues,
  ping,
  syncRunQueues,
} from "./queue-state";
import {
  addRatchetDebtItem,
  getRatchetConfig,
  getRatchetOverview,
  getRatchetSelectionForRun,
  listRatchetConfigs,
  listRatchetDebtItems,
  triggerRatchet,
  upsertRatchetConfig,
} from "./ratchet-trigger";
import {
  confirmExecutionEventProgress,
  getReconciliationState,
  getRunReconciliation,
  listCapacityReservations,
  listSharedResourceReservations,
  reconcile,
  reconcileSharedResources,
  recordManifestReports,
  renewRunProgress,
  transferRunForRunnerSaturation,
} from "./reservation-state";
import {
  cleanRetentionArtifact,
  cleanRetentionRunResult,
  listRetentionArtifacts,
  listRetentionCleanups,
  listRetentionGrantEvents,
  listRetentionLocalItems,
  listRetentionRuns,
  recordRetentionExpiration,
  recordRetentionLocalReport,
} from "./retention-records";
import {
  applyRetroProposalDecision,
  clearProjectRetroConfig,
  createRetroProposal,
  getRetroProposal,
  listRetroIntegratedDeliveries,
  listRetroProposals,
  setProjectRetroConfig,
} from "./retro-proposals";
import {
  claimNextRun,
  confirmOffer,
  expireOffers,
  listOffers,
} from "./run-claim";
import {
  addArtifact,
  finalizeRunContext,
  getRunContextArtifact,
  getRunContextFacts,
  getRunContextLifecycle,
  getRunContextPackagingFacts,
  getRunCheckpoint,
  listArtifacts,
  persistRunContext,
} from "./run-context";
import {
  addEvent,
  addFencedEvent,
  addRunnerEvent,
  getEvents,
  listEvents,
  listEventsAfter,
} from "./run-events";
import {
  completeTerminalRun,
  requeueBlockedRun,
  updateRunStatus,
} from "./run-lifecycle";
import {
  getRunner,
  heartbeatRunner,
  listRunners,
  registerRunner,
  resetStaleRunnerStage,
  verifyRunnerRecovery,
} from "./runners";
import {
  createRun,
  getRun,
  listActiveRunsForRunner,
  listRunAncestors,
  listWorkTitles,
  listRuns,
  listTerminalRunsWithoutContext,
  recordCleanBaseProof,
  recover,
  rehydrationSummary,
  updateRunSelection,
  verifyFencingToken,
} from "./runs";
import {
  createScheduledIntegrationValidation,
  createScheduledReview,
  getRunReviewForRun,
  getRunReworkForRun,
  getRunValidationForRun,
  getVisualReviewForRun,
  listRunReviews,
  listRunReworks,
  listRunValidations,
  listVisualReviews,
} from "./scheduled-reviews";
import { initSchema } from "./schema";
import {
  getBudget,
  getMaintenanceAdmission,
  getMaintenanceOverview,
  getQuota,
  listApplicableBudgets,
  listBudgetReservations,
  listBudgets,
  listQuotaReservations,
  listQuotas,
  upsertBudget,
  upsertMaintenanceLimits,
  upsertQuota,
} from "./spending-limits";
import {
  acceptGitHubTrigger,
  acceptStructuredTrigger,
  getTrigger,
  listTriggers,
  recordTriggerIgnored,
} from "./triggers";
import {
  getApprovedReference,
  getApprovedReferenceOriginal,
  getVisualEvidence,
  getVisualEvidenceDerivativeContent,
  getVisualEvidenceOriginal,
  listApprovedReferences,
  listVisualEvidence,
  recordApprovedReference,
  recordVisualEvidence,
  recordVisualEvidenceBatch,
  recordVisualEvidenceDerivative,
} from "./visual-records";

/** Runs a store function on the connection pool of one FactoryStore. */
type PoolFunction<A extends unknown[], R> = (pool: Pool, ...args: A) => R;

/**
 * The persistent authority. Each member is one operation implemented by its
 * domain module; this class only owns the connection pool.
 */
export class FactoryStore {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
  }

  init(): Promise<void> {
    return initSchema(this.pool);
  }

  close(): Promise<void> {
    return this.pool.end();
  }

  readonly ping = this.on(ping);
  readonly upsertProject = this.on(upsertProject);
  readonly listProjects = this.on(listProjects);
  readonly setProjectDecisionObservation = this.on(
    setProjectDecisionObservation,
  );
  readonly clearProjectDecisionObservation = this.on(
    clearProjectDecisionObservation,
  );
  readonly setProjectDecisionActivation = this.on(setProjectDecisionActivation);
  readonly clearProjectDecisionActivation = this.on(
    clearProjectDecisionActivation,
  );
  readonly setProjectRetroConfig = this.on(setProjectRetroConfig);
  readonly clearProjectRetroConfig = this.on(clearProjectRetroConfig);
  readonly listRetroIntegratedDeliveries = this.on(
    listRetroIntegratedDeliveries,
  );
  readonly createRetroProposal = this.on(createRetroProposal);
  readonly listRetroProposals = this.on(listRetroProposals);
  readonly getRetroProposal = this.on(getRetroProposal);
  readonly applyRetroProposalDecision = this.on(applyRetroProposalDecision);
  readonly getProject = this.on(getProject);
  readonly createMission = this.on(createMission);
  readonly applyImplementationPauseOperation = this.on(
    applyImplementationPauseOperation,
  );
  readonly listMissions = this.on(listMissions);
  readonly getMission = this.on(getMission);
  readonly upsertBudget = this.on(upsertBudget);
  readonly getBudget = this.on(getBudget);
  readonly listBudgets = this.on(listBudgets);
  readonly listApplicableBudgets = this.on(listApplicableBudgets);
  readonly listBudgetReservations = this.on(listBudgetReservations);
  readonly upsertMaintenanceLimits = this.on(upsertMaintenanceLimits);
  readonly getMaintenanceAdmission = this.on(getMaintenanceAdmission);
  readonly getMaintenanceOverview = this.on(getMaintenanceOverview);
  readonly upsertRatchetConfig = this.on(upsertRatchetConfig);
  readonly getRatchetConfig = this.on(getRatchetConfig);
  readonly listRatchetConfigs = this.on(listRatchetConfigs);
  readonly addRatchetDebtItem = this.on(addRatchetDebtItem);
  readonly listRatchetDebtItems = this.on(listRatchetDebtItems);
  readonly getRatchetOverview = this.on(getRatchetOverview);
  readonly getRatchetSelectionForRun = this.on(getRatchetSelectionForRun);
  readonly triggerRatchet = this.on(triggerRatchet);
  readonly listRunQueues = this.on(listRunQueues);
  readonly listQueueRegimes = this.on(listQueueRegimes);
  readonly getQueueRegime = this.on(getQueueRegime);
  readonly syncRunQueues = this.on(syncRunQueues);
  readonly listAttemptUsage = this.on(listAttemptUsage);
  readonly recordAttemptUsage = this.on(recordAttemptUsage);
  readonly upsertQuota = this.on(upsertQuota);
  readonly getQuota = this.on(getQuota);
  readonly listQuotas = this.on(listQuotas);
  readonly listQuotaReservations = this.on(listQuotaReservations);
  readonly registerRunner = this.on(registerRunner);
  readonly heartbeatRunner = this.on(heartbeatRunner);
  readonly verifyRunnerRecovery = this.on(verifyRunnerRecovery);
  readonly resetStaleRunnerStage = this.on(resetStaleRunnerStage);
  readonly listRunners = this.on(listRunners);
  readonly getRunner = this.on(getRunner);
  readonly createRun = this.on(createRun);
  readonly getRun = this.on(getRun);
  readonly getRunReviewForRun = this.on(getRunReviewForRun);
  readonly listRunReviews = this.on(listRunReviews);
  readonly getRunReworkForRun = this.on(getRunReworkForRun);
  readonly getVisualReviewForRun = this.on(getVisualReviewForRun);
  readonly listVisualReviews = this.on(listVisualReviews);
  readonly listRunReworks = this.on(listRunReworks);
  readonly createScheduledReview = this.on(createScheduledReview);
  readonly getRunValidationForRun = this.on(getRunValidationForRun);
  readonly listRunValidations = this.on(listRunValidations);
  readonly createScheduledIntegrationValidation = this.on(
    createScheduledIntegrationValidation,
  );
  readonly listRuns = this.on(listRuns);
  readonly listRunAncestors = this.on(listRunAncestors);
  readonly listWorkTitles = this.on(listWorkTitles);
  readonly recordCleanBaseProof = this.on(recordCleanBaseProof);
  readonly verifyFencingToken = this.on(verifyFencingToken);
  readonly listActiveRunsForRunner = this.on(listActiveRunsForRunner);
  readonly listTerminalRunsWithoutContext = this.on(
    listTerminalRunsWithoutContext,
  );
  readonly rehydrationSummary = this.on(rehydrationSummary);
  readonly claimNextRun = this.on(claimNextRun);
  readonly confirmOffer = this.on(confirmOffer);
  readonly expireOffers = this.on(expireOffers);
  readonly listOffers = this.on(listOffers);
  readonly listCapacityReservations = this.on(listCapacityReservations);
  readonly listOutstandingCapacityReservations = this.on(
    listOutstandingCapacityReservations,
  );
  readonly releaseTerminalCapacityReservations = this.on(
    releaseTerminalCapacityReservations,
  );
  readonly listSharedResourceReservations = this.on(
    listSharedResourceReservations,
  );
  readonly renewRunProgress = this.on(renewRunProgress);
  readonly confirmExecutionEventProgress = this.on(
    confirmExecutionEventProgress,
  );
  readonly reconcile = this.on(reconcile);
  readonly reconcileSharedResources = this.on(reconcileSharedResources);
  readonly recordManifestReports = this.on(recordManifestReports);
  readonly getReconciliationState = this.on(getReconciliationState);
  readonly getRunReconciliation = this.on(getRunReconciliation);
  readonly reserveAttempt = this.on(reserveAttempt);
  readonly transferRunForRunnerSaturation = this.on(
    transferRunForRunnerSaturation,
  );
  readonly updateRunSelection = this.on(updateRunSelection);
  readonly updateRunStatus = this.on(updateRunStatus);
  readonly requeueBlockedRun = this.on(requeueBlockedRun);
  readonly addArtifact = this.on(addArtifact);
  readonly recordVisualEvidenceBatch = this.on(recordVisualEvidenceBatch);
  readonly recordVisualEvidence = this.on(recordVisualEvidence);
  readonly recordVisualEvidenceDerivative = this.on(
    recordVisualEvidenceDerivative,
  );
  readonly getVisualEvidenceDerivativeContent = this.on(
    getVisualEvidenceDerivativeContent,
  );
  readonly listVisualEvidence = this.on(listVisualEvidence);
  readonly getVisualEvidence = this.on(getVisualEvidence);
  readonly getVisualEvidenceOriginal = this.on(getVisualEvidenceOriginal);
  readonly recordApprovedReference = this.on(recordApprovedReference);
  readonly listApprovedReferences = this.on(listApprovedReferences);
  readonly getApprovedReference = this.on(getApprovedReference);
  readonly getApprovedReferenceOriginal = this.on(getApprovedReferenceOriginal);
  readonly getRunContextFacts = this.on(getRunContextFacts);
  readonly getRunContextPackagingFacts = this.on(getRunContextPackagingFacts);
  readonly persistRunContext = this.on(persistRunContext);
  readonly finalizeRunContext = this.on(finalizeRunContext);
  readonly completeTerminalRun = this.on(completeTerminalRun);
  readonly getRunContextLifecycle = this.on(getRunContextLifecycle);
  readonly getRunContextArtifact = this.on(getRunContextArtifact);
  readonly recover = this.on(recover);
  readonly listArtifacts = this.on(listArtifacts);
  readonly getRunCheckpoint = this.on(getRunCheckpoint);
  readonly acceptStructuredTrigger = this.on(acceptStructuredTrigger);
  readonly recordOperation = this.on(recordOperation);
  readonly listOperations = this.on(listOperations);
  readonly listAllOperations = this.on(listAllOperations);
  readonly listSelfMaintenanceDecisionOperations = this.on(
    listSelfMaintenanceDecisionOperations,
  );
  readonly recordSelfMaintenanceDecision = this.on(
    recordSelfMaintenanceDecision,
  );
  readonly getOperation = this.on(getOperation);
  readonly getOperationResolution = this.on(getOperationResolution);
  readonly listOperationResolutions = this.on(listOperationResolutions);
  readonly recordOperationResolution = this.on(recordOperationResolution);
  readonly acceptRunIntegration = this.on(acceptRunIntegration);
  readonly createRunIntegrationIntent = this.on(createRunIntegrationIntent);
  readonly setRunIntegrationIntentWorkspace = this.on(
    setRunIntegrationIntentWorkspace,
  );
  readonly finishRunIntegrationIntent = this.on(finishRunIntegrationIntent);
  readonly getRunIntegrationIntent = this.on(getRunIntegrationIntent);
  readonly listRunIntegrationIntents = this.on(listRunIntegrationIntents);
  readonly listPendingIntegrationCleanups = this.on(
    listPendingIntegrationCleanups,
  );
  readonly markRunIntegrationIntentCleanupCompleted = this.on(
    markRunIntegrationIntentCleanupCompleted,
  );
  readonly getRunIntegrationForRun = this.on(getRunIntegrationForRun);
  readonly listRunIntegrations = this.on(listRunIntegrations);
  readonly acceptRunEnvironmentPublication = this.on(
    acceptRunEnvironmentPublication,
  );
  readonly getRunEnvironmentPublicationForRun = this.on(
    getRunEnvironmentPublicationForRun,
  );
  readonly listRunEnvironmentPublications = this.on(
    listRunEnvironmentPublications,
  );
  readonly acceptGitHubTrigger = this.on(acceptGitHubTrigger);
  readonly acceptHumanResponse = this.on(acceptHumanResponse);
  readonly listRunProofs = this.on(listRunProofs);
  readonly listProofs = this.on(listProofs);
  readonly observeProjectBase = this.on(observeProjectBase);
  readonly getBlockedCommentPublication = this.on(getBlockedCommentPublication);
  readonly saveBlockedCommentPublication = this.on(
    saveBlockedCommentPublication,
  );
  readonly getReviewPublication = this.on(getReviewPublication);
  readonly listReviewPublications = this.on(listReviewPublications);
  readonly claimReviewPublication = this.on(claimReviewPublication);
  readonly saveReviewPublication = this.on(saveReviewPublication);
  readonly getRunPublication = this.on(getRunPublication);
  readonly listRunPublications = this.on(listRunPublications);
  readonly saveRunPublication = this.on(saveRunPublication);
  readonly recordTriggerIgnored = this.on(recordTriggerIgnored);
  readonly listTriggers = this.on(listTriggers);
  readonly getTrigger = this.on(getTrigger);
  readonly listSlices = this.on(listSlices);
  readonly getSlice = this.on(getSlice);
  readonly setSliceGitHubIssue = this.on(setSliceGitHubIssue);
  readonly markSliceLinked = this.on(markSliceLinked);
  readonly getDecompositionPublication = this.on(getDecompositionPublication);
  readonly saveDecompositionPublication = this.on(saveDecompositionPublication);
  readonly addEvent = this.on(addEvent);
  readonly addFencedEvent = this.on(addFencedEvent);
  readonly addRunnerEvent = this.on(addRunnerEvent);
  readonly getEvents = this.on(getEvents);
  readonly listEvents = this.on(listEvents);
  readonly listEventsAfter = this.on(listEventsAfter);
  readonly listRetentionRuns = this.on(listRetentionRuns);
  readonly listRetentionArtifacts = this.on(listRetentionArtifacts);
  readonly listRetentionGrantEvents = this.on(listRetentionGrantEvents);
  readonly listRetentionCleanups = this.on(listRetentionCleanups);
  readonly listRetentionLocalItems = this.on(listRetentionLocalItems);
  readonly recordRetentionExpiration = this.on(recordRetentionExpiration);
  readonly cleanRetentionArtifact = this.on(cleanRetentionArtifact);
  readonly cleanRetentionRunResult = this.on(cleanRetentionRunResult);
  readonly recordRetentionLocalReport = this.on(recordRetentionLocalReport);
  readonly createDecisionDefinition = this.on(createDecisionDefinition);
  readonly listDecisionDefinitions = this.on(listDecisionDefinitions);
  readonly getDecisionDefinition = this.on(getDecisionDefinition);
  readonly markDecisionDefinitionUsed = this.on(markDecisionDefinitionUsed);
  readonly createDecisionObservation = this.on(createDecisionObservation);
  readonly getDecisionObservation = this.on(getDecisionObservation);
  readonly listDecisionObservations = this.on(listDecisionObservations);
  readonly recordDecisionObservationEvaluation = this.on(
    recordDecisionObservationEvaluation,
  );
  readonly recordDecisionObservationOutcome = this.on(
    recordDecisionObservationOutcome,
  );
  readonly recordDecisionObservationAgreement = this.on(
    recordDecisionObservationAgreement,
  );
  readonly createHistoricalCaseSet = this.on(createHistoricalCaseSet);
  readonly listHistoricalCaseSets = this.on(listHistoricalCaseSets);
  readonly getHistoricalCaseSet = this.on(getHistoricalCaseSet);
  readonly createDecisionEvaluation = this.on(createDecisionEvaluation);
  readonly getDecisionEvaluation = this.on(getDecisionEvaluation);
  readonly listDecisionEvaluations = this.on(listDecisionEvaluations);
  readonly getConsumptionObservation = this.on(getConsumptionObservation);
  readonly createMetricDefinition = this.on(createMetricDefinition);
  readonly listMetricDefinitions = this.on(listMetricDefinitions);
  readonly getMetricDefinition = this.on(getMetricDefinition);
  readonly getDeliveryFlowMetrics = this.on(getDeliveryFlowMetrics);
  readonly getReliabilityMetrics = this.on(getReliabilityMetrics);
  readonly getCostPerAcceptedDeliveryMetrics = this.on(
    getCostPerAcceptedDeliveryMetrics,
  );
  readonly recordMetricSnapshot = this.on(recordMetricSnapshot);
  readonly listMetricSnapshots = this.on(listMetricSnapshots);
  readonly getMetricSnapshot = this.on(getMetricSnapshot);
  readonly getStatusSummary = this.on(getStatusSummary);
  readonly getWorkGraph = this.on(getWorkGraph);
  readonly listPrices = this.on(listPrices);
  readonly addPrice = this.on(addPrice);
  readonly getCostReport = this.on(getCostReport);
  readonly getDeliveryEvidence = this.on(getDeliveryEvidence);
  readonly openCiExperiment = this.on(openCiExperiment);
  readonly getOpenCiExperiment = this.on(getOpenCiExperiment);
  readonly closeCiExperiment = this.on(closeCiExperiment);
  readonly listCiExperiments = this.on(listCiExperiments);
  readonly listRunTroubles = this.on(listRunTroubles);
  readonly listSkillUsage = this.on(listSkillUsage);
  readonly listSpecs = this.on(listSpecs);
  readonly getSpec = this.on(getSpec);
  readonly createSpec = this.on(createSpec);
  readonly addSpecTurn = this.on(addSpecTurn);
  readonly setSpecTurnRun = this.on(setSpecTurnRun);
  readonly approveSpec = this.on(approveSpec);
  readonly setSpecIssue = this.on(setSpecIssue);
  readonly setSpecMission = this.on(setSpecMission);
  readonly cancelRun = this.on(cancelRun);
  readonly redirectRun = this.on(redirectRun);
  readonly requestRework = this.on(requestRework);
  readonly setWorkDependency = this.on(setWorkDependency);
  readonly setWorkCompletion = this.on(setWorkCompletion);
  readonly syncIssueWork = this.on(syncIssueWork);
  readonly listOpenIssueBlockers = this.on(listOpenIssueBlockers);
  readonly createAccessToken = this.on(createAccessToken);
  readonly getAccessToken = this.on(getAccessToken);
  readonly listAccessTokens = this.on(listAccessTokens);
  readonly revokeAccessToken = this.on(revokeAccessToken);
  readonly authorizeSecretUse = this.on(authorizeSecretUse);
  readonly finishSecretUse = this.on(finishSecretUse);
  readonly grantVaultSecret = this.on(grantVaultSecret);
  readonly listGrantedSecrets = this.on(listGrantedSecrets);
  readonly listVaultSecrets = this.on(listVaultSecrets);
  readonly listVaultUses = this.on(listVaultUses);
  readonly listVaultValuesToReseal = this.on(listVaultValuesToReseal);
  readonly resealVaultSecret = this.on(resealVaultSecret);
  readonly retireVaultSecret = this.on(retireVaultSecret);
  readonly revokeVaultGrant = this.on(revokeVaultGrant);
  readonly saveVaultSecret = this.on(saveVaultSecret);
  readonly getRunnerStart = this.on(getRunnerStart);
  readonly listFactorySettingChanges = this.on(listFactorySettingChanges);
  readonly listProjectVariables = this.on(listProjectVariables);
  readonly recordFactorySettingChange = this.on(recordFactorySettingChange);
  readonly removeProjectVariable = this.on(removeProjectVariable);
  readonly setProjectVariable = this.on(setProjectVariable);
  readonly addQaExecution = this.on(addQaExecution);
  readonly createQaAssessment = this.on(createQaAssessment);
  readonly getQaAssessment = this.on(getQaAssessment);
  readonly getQaFile = this.on(getQaFile);
  readonly listQaAssessments = this.on(listQaAssessments);
  readonly listQaRegressions = this.on(listQaRegressions);
  readonly saveQaRegression = this.on(saveQaRegression);
  readonly saveQaReport = this.on(saveQaReport);
  readonly updateQaAssessment = this.on(updateQaAssessment);
  readonly answerChoice = this.on(answerChoice);
  readonly createDispatcherTurn = this.on(createDispatcherTurn);
  readonly decideDispatcherCommand = this.on(decideDispatcherCommand);
  readonly endDispatcherTurn = this.on(endDispatcherTurn);
  readonly finishDispatcherCommand = this.on(finishDispatcherCommand);
  readonly listChoices = this.on(listChoices);
  readonly listDispatcherTurns = this.on(listDispatcherTurns);
  readonly recordChoices = this.on(recordChoices);

  private on<A extends unknown[], R>(
    run: PoolFunction<A, R>,
  ): (...args: A) => R {
    return (...args) => run(this.pool, ...args);
  }
}
