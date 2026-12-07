/**
 * `gen-ai extend` — see `FLOWS.extend` for everything declarative about this
 * command (any catalog v2v model whose id/workflow says extend). The entire
 * orchestration lives in the builder.
 */
import { FLOWS } from '#flows';
import { createOperationCommand } from '../../01-command-builder/builder.ts';

export default createOperationCommand(FLOWS.extend);
