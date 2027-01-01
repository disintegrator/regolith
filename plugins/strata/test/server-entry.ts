// Disposable app and page fixtures never inherit the host's pilot configuration.
import { configuredServer } from "../server-factory.ts";

export default configuredServer({});
