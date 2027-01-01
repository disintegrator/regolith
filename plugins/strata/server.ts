import { configuredServer, serverConfig } from "./server-factory.ts";

const config = serverConfig(process.platform, process.env.STRATA_PILOT_DIR);
export default configuredServer(config);
