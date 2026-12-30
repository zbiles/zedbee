import { defined } from "../../../shared/defined.js";
import type { ProjectRequests } from "./project-requests.js";
import type {
  ProjectFormatSupport,
  ProjectFormatResult,
  ImportableNativeConfig,
} from "../../../core/checks/contract/project-prettier.js";

export interface ProjectFormatterSession {
  classify(file: string): Promise<ProjectFormatSupport>;
  format(file: string, source: string): Promise<ProjectFormatResult>;
  readConfigForImport(configPath: string): Promise<ImportableNativeConfig>;
  /** Consent-required evaluation of a package-exported shared configuration. */
  readSharedConfigForImport(
    configPackage: string,
    originConfig?: string,
  ): Promise<ImportableNativeConfig>;
  close(): Promise<void>;
}

export function formatterSession(
  requests: ProjectRequests,
  close: () => Promise<void>,
): ProjectFormatterSession {
  return Object.freeze({
    async classify(file: string): Promise<ProjectFormatSupport> {
      const reply = await requests.send("classify", { file });
      if (reply.operation !== "classify") throw new Error("Unexpected reply");
      return reply.result;
    },
    async format(file: string, source: string): Promise<ProjectFormatResult> {
      const reply = await requests.send("format", { file, source });
      if (reply.operation !== "format") throw new Error("Unexpected reply");
      return reply.result;
    },
    async readConfigForImport(
      configPath: string,
    ): Promise<ImportableNativeConfig> {
      const reply = await requests.send("importConfig", {
        configFile: configPath,
      });
      if (reply.operation !== "importConfig")
        throw new Error("Unexpected reply");
      return reply.result;
    },
    async readSharedConfigForImport(
      configPackage: string,
      originConfig?: string,
    ): Promise<ImportableNativeConfig> {
      const reply = await requests.send("importConfig", {
        configPackage,
        ...defined({ originConfig }),
      });
      if (reply.operation !== "importConfig")
        throw new Error("Unexpected reply");
      return reply.result;
    },
    close,
  });
}
