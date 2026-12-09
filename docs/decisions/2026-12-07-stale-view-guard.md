# Checked write targets for stale views

Accepted for Luxel 0.2.0 on 2026-12-08. This is approach A, the checked-target design.

A browser session can have several tabs. If a detail view and its handler share the session's
selected record, a later selection in another tab can change what a write would act on. The
gateway already receives an item key for collection actions and row changes. The factory can
compare that explicit key to the current selection inside the write transaction.

A session view with writes declares its subject kind and its resolver, or declares
`subject: 'none'`. A write declares its own target class. `'subject'` needs a keyed dispatch of
the subject's resource kind and a status zone. `'select'` uses the scoped key as the absolute
selection destination. `'own'` declares selection independence. Static forms can receive an existing session, so a
static write must declare independence. Both `luxel build` and
`luxel check` validate the declarations and dispatches. Startup requires the executable resolver
for every declared kind. Screen declarations cross the confined build as data, and the function
runs only from the server bundle. Legacy view contracts use `policy.refs.param` and an exported
`defineSubject` in the server events module.

The factory validates policy and object scope before taking the view's write lock. It resolves
the selection in the write transaction before the version check. A mismatch returns
`409 STALE_VIEW`, recovery `none`, and “This page is out of date. Reload the page.” A matching
key uses the ordinary version rules. Handlers receive the captured key as `ctx.target` and are
responsible for using it in their writes. All selection writers share the resolver's selection
row lock. The factory checks the selection again before commit, and a mismatch at that point
rolls back both the effects and the claim. A fresh refusal can be persisted for an exact replay.
An exact replay of a committed write keeps the stored acknowledgement, including navigation.
An attempt that rolled back is checked again.

Hand-written adapters are refused for subject writes at initial or dynamic registration, using
trusted metadata for the base contract, translations and surfaces. A dynamic proposal and its
restored form must offer a status zone for each checked action. The existing restrictions on
sign-in, session cookies, and checking a result before commit continue to apply.

DOM and Canvas both have a frame interval between a state update and its visible paint. Canvas
activation uses the current zone state. The owner accepted this presentation boundary for 0.2.0
(Q1). The guarantee covers the dispatched key and the event transaction. Choosing the right
SQL mutation target remains the handler's obligation (Q2). The target check precedes P4 version
checking (Q3). Factory adapters alone may serve subject writes (Q4).

The D3 exception adds `STALE_VIEW` to the closed gateway error table in
[VSA 0.9](../spec/vsa-0.9.md#62-errors). The compact runtime decoder already accepts the code's
grammar and displays the supplied message for recovery `none`. The VSA version, v2 view tokens,
request format and integration runtime modules retain their existing bytes and behavior.
