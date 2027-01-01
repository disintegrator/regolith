import { configuredServer, serverConfig } from "./server-factory.ts";

const config = serverConfig(process.platform, process.env.STRATA_PILOT_DIR, process.env.STRATA_DATADOG_MCP_ID);
export default configuredServer(config);
