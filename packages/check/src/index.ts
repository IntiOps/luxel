// @luxel-framework/check — luxel check as a library (ADR-020): the same diagnostics as luxel build, the
// app's policies verified on a build, and the gate for dynamic surfaces.
export * from './diagnostics.js';
export { type Decoding, decodingsOf, type ExposureContext, type Finding, findExposures, findExposuresIn, lineColumn, type PublicForm, publicForms, SECRET_PATTERNS } from './exposure.js';
export { holdsPending, modulesFor, RUNTIME_MODULES, type RuntimeLayout, type RuntimeModuleInfo, type RuntimeShipment, type VariantSettings } from './layout.js';
export { COMPONENT_OF_KIND, DATA_CLASS_RANK, DEFAULT_POLICIES, opensWithoutSession, POLICY_KINDS, type Policies, type PolicyResult, type Verifiability } from './policies.js';
export {
  assembleItem,
  assembleNumbers,
  checkItemTemplate,
  checkMarkup,
  checkNumberChildren,
  checkProjectionTemplate,
  checkSlotMapMarkup,
  HTML_ELEMENTS,
  inspectMarkup,
  type MarkupOptions,
  type MarkupResult,
  markupShape,
  PROBE,
  parseMarkup,
  SVG_ELEMENTS,
} from './markup.js';
export { checkTargetDeclarations, checkTargetDispatches } from './targets.js';
export { LOCK_SCOPE_KINDS, lockScopeProblem } from './lock-scope.js';
export { checkMessageTemplate } from './message-template.js';
export { checkProject, type ProjectReport } from './project.js';
export { type CheckedIdentityConfig, checkIdentityConfig, DEFAULT_IDENTITY_JWT_ALGORITHMS, IDENTITY_CONFIG_FIELDS, IDENTITY_JWT_ALGORITHMS, IDENTITY_TOKEN_HEADER_NAMES, type IdentityJwtAlgorithm, type IdentityTokenHeaderName, isGatewaySignOutPath, isIdentityJwtAlgorithm } from './identity-config.js';
export { DEFAULT_INLINE_BUDGET, fitsInline, type InlineBudget, type InlineMeasure, inlineBudget, inlineSize } from './css-budget.js';
export { checkHandlerText, checkReadHandlers, checkSignInLimits, checkStaticLoads, checkStaticLoadText, eventRefs, pendingLoadViews, viewRefs } from './read-check.js';
export { checkSurface, projectSurface, type Surface, type SurfaceCheck, type SurfaceComponent, type SurfaceContext, surfaceContractNeedsSignIn, type SurfaceContractView, surfaceHandlerProof, type SurfaceStyle, surfaceViewId } from './surface.js';
export { linkHref, linkProblems, MAX_ROUTE_PATH, ROUTE_PATH, type ResolvedRoute, type RouteConfig, type RouteDecl, type RouteEntry, type RouteProblem, type RouteTable, readRoutes, resolveRoute, routePathProblem, routeProblemCode, routeTable } from './routes.js';
export { BUNDLED_SESSION_STORE_KINDS, identitySessionStoreRefusal, identityStreamRefusal, SUPPORT_MATRIX_CODES, type StreamSettings, type SupportMatrixCode, type SupportMatrixRefusal } from './support-matrix.js';
