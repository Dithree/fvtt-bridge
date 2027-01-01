/**
 * RPC 动作注册表与分发器（全部 14 个标准动作）。
 */
import { handleCompendiumList, handleCompendiumManage, handleCompendiumSearch } from './compendium.mjs';
import { handleWorldSearch, handleWorldStatus } from './discovery.mjs';
import {
  handleActorManage,
  handleDocumentDelete,
  handleDocumentGet,
  handleDocumentRestoreSnapshot,
  handleDocumentUpsert,
  handleFileUpload,
  handleGmOp,
} from './documents.mjs';
import { handlePcAdvancementApply, handlePcAdvancementInspect, handlePcRebindConsumptions } from './pc-advancement.mjs';
import { handlePcAssemble, handlePcCreateBlank, handlePcImportFromSpec, handlePcSwapItem } from './pc-assembler.mjs';
import {
  handleCanvasScreenshot,
  handlePlayerEndTurn,
  handlePlayerGetChatLog,
  handlePlayerGetContext,
  handlePlayerLogout,
  handlePlayerManageItem,
  handlePlayerMoveToken,
  handlePlayerRequestCheck,
  handlePlayerRest,
  handlePlayerRoll,
  handlePlayerSay,
  handlePlayerTarget,
  handlePlayerUpdateState,
  handlePlayerUseAction,
} from './player-actions.mjs';
import { handlePlayerPrompts, handlePlayerRespondPrompt } from './player-prompts.mjs';
import { handlePlayerBatchAct } from './batch-combat.mjs';
import { handleSandboxTest } from './sandbox-test.mjs';
import { handleExportSummary } from './sheet-summary.mjs';
import { handleSceneTactics } from './spatial.mjs';

const HANDLERS = {
  'world.status': handleWorldStatus,
  'world.search': handleWorldSearch,
  'compendium.list': handleCompendiumList,
  'compendium.search': handleCompendiumSearch,
  'compendium.manage': handleCompendiumManage,
  'document.get': handleDocumentGet,
  'document.export_summary': handleExportSummary,
  'document.upsert': handleDocumentUpsert,
  'actor.manage': handleActorManage,
  'document.delete': handleDocumentDelete,
  'document.restore_snapshot': handleDocumentRestoreSnapshot,
  'pc.assemble': handlePcAssemble,
  'pc.create_blank': handlePcCreateBlank,
  'pc.import_from_spec': handlePcImportFromSpec,
  'pc.advancement_inspect': handlePcAdvancementInspect,
  'pc.advancement_apply': handlePcAdvancementApply,
  'pc.rebind_consumptions': handlePcRebindConsumptions,
  'pc.swap_item': handlePcSwapItem,
  'player.get_context': handlePlayerGetContext,
  'player.get_chat_log': handlePlayerGetChatLog,
  'player.roll': handlePlayerRoll,
  'player.use_action': handlePlayerUseAction,
  'player.end_turn': handlePlayerEndTurn,
  'player.logout': handlePlayerLogout,
  'player.manage_item': handlePlayerManageItem,
  'player.update_state': handlePlayerUpdateState,
  'player.target': handlePlayerTarget,
  'player.move_token': handlePlayerMoveToken,
  'player.rest': handlePlayerRest,
  'player.say': handlePlayerSay,
  'player.request_check': handlePlayerRequestCheck,
  'player.prompts': handlePlayerPrompts,
  'player.respond_prompt': handlePlayerRespondPrompt,
  'player.batch_act': handlePlayerBatchAct,
  'scene.tactics': handleSceneTactics,
  'canvas.screenshot': handleCanvasScreenshot,
  'sandbox.test': handleSandboxTest,
  'gm.op': handleGmOp,
  'file.upload': handleFileUpload,
};

export const REGISTERED_ACTIONS = Object.freeze(Object.keys(HANDLERS));

export async function dispatchRpc(action, params = {}, ctx = {}) {
  const fn = HANDLERS[action];
  if (!fn) {
    const err = new Error(`未知 RPC action: ${action}`);
    err.code = 'UNKNOWN_ACTION';
    err.details = { available: REGISTERED_ACTIONS };
    throw err;
  }
  return await fn(params || {}, ctx);
}
