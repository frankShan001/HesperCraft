import test from 'node:test';
import assert from 'node:assert/strict';
import { operationFeedback } from '../entry/src/main/ets/model/OperationFeedback.ts';
test('domain explanation remains intact and technical code is separate',()=>{
  assert.deepEqual(operationFeedback('E_DRAFT_SAVE：草稿未保存，当前输入仍保留。'),{message:'草稿未保存，当前输入仍保留。',code:'E_DRAFT_SAVE'});
  assert.deepEqual(operationFeedback('已取消保存'),{message:'已取消保存',code:''});
  assert.equal(operationFeedback('read E_SOURCE failed').code,'');
});
test('bare errors offer a next step without claiming rollback or retrying writes',()=>{
  assert.match(operationFeedback('E_QUERY_TIMEOUT').message,/先核对状态/);
  assert.match(operationFeedback('E_UNKNOWN').message,/尚未确认/);
  assert.match(operationFeedback('E_HISTORY_SAVE').message,/输入仍保留/);
  assert.match(operationFeedback('E_EXPORT_LIMIT').message,/已有应用保留/);
});
