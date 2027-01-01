import { parse } from "node:path";

/**
 * Where processes that outlive a command start. Reinstalling Swarm replaces its
 * own folder, and a process whose folder is gone cannot even ask where it is.
 */
export const LASTING_DIRECTORY = parse(process.execPath).root;
