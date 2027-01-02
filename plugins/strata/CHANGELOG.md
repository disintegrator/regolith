## [Unreleased]

### Changed

- Open a live dashboard on multiple devices. Each visible screen requests its own readings immediately and refreshes independently, so additional screens can increase source queries.
- Reuse time columns across linked selections and zooms on large investigations. Short dashboard series stay in JavaScript and skip unnecessary gap allocations.

### Added

- Filter series by label and show the top five by peak or mean in the visible chart window. Dense evidence uses Blood for ranking; short dashboard series use JavaScript.
- Show a synthetic investigation in the transcript, validate supplied evidence offline or, after approval, publish a frozen session board with plots, logs, spans and notes.
- Compare multiple Pi MCP metric sources in one dashboard. Reuse input queries for overlays, sums, differences, ratios and percentages. Portable drafts can include views and source hints.
- Read a 15-, 30- or 60-minute interval ending up to 30 days ago without changing the dashboard’s saved refresh settings.
- Read compact, consistently scaled axes for bytes, counts, rates and durations. Exact values retain source precision.
- Open a project or session board directly to your saved dashboard or, if none, a draft addressed to you. Agent proposals persist for up to seven days without granting access or running queries. Evidence links keep their original destinations.
- Review a unique Datadog match and enable the exact dashboard in one step. Approved charts refresh only while visible, without a model turn. Returning resumes refresh unless manually paused. Disable automatic reads across visits.
- Distinguish chart lines with a larger palette for light and dark themes. Legend swatches match the lines, and selecting a series brings it to the front.
- Inspect dense grouped charts without losing long series labels, empty buckets or missing tails. A dashboard can now show up to 512 series and 24,576 samples.
- Build a private live dashboard on a project or session board. Each panel selects its own MCP source and query. Panels share a rolling window and a manual, one-minute or five-minute refresh policy.
- Edit grouped charts and filters, import and export portable dashboard recipes, and convert supported Datadog dashboard JSON. Agents can draft recipes offline, without reading sources or saved queries.
- Keep personal dashboard settings separate from temporary read grants. Each grant lasts at most an hour and stops on loss of access. Results are not published with the board.
- Preview one fixed 15-minute aggregate from a local synthetic fixture. Review the limits before reading, then decide separately whether to share the exact counts as frozen evidence. This action never accesses an external source.
- A separate, default-off private pilot can read a pinned HTTPS aggregate with an operator's one-use permit and the named person's approval. The pilot cannot publish evidence. Removing the arm file stops new requests and cancels pending work.

## [0.1.0]

### Added

- Create Strata boards in Pi Roam workspaces, browse inherited boards and try a local checkout investigation.
- Inspect aligned series, spans and events. Follow a synthetic dashboard or publish a bounded snapshot, then freeze, link and pin evidence.
- Discuss marked selections, cite evidence in replies and explicitly invite an authorized session's agent to answer a question.
- Review shared definition changes, detect competing edits and promote a synthetic template without copying captured data or access grants.
- Group panels, derive named sums, differences and ratios, and cite the resulting buckets.
- Validate publications, replace panels by ID and append approved supplied snapshots in Code Mode.
