import { appTasks } from '@ohos/hvigor-ohos-plugin';
import { hvigor } from '@ohos/hvigor';
const gate = require('./scripts/package-gate.cjs');
let packaging = false;

hvigor.nodesEvaluated(() => {
  const requested = hvigor.getCommandEntryTask() || [];
  packaging = requested.some((name: string) => /assemble|PackageHap|SignHap|CompileArkTS/i.test(name));
  if (packaging) gate.projectTrust(__dirname);
  hvigor.getRootNode().subNodes(node => {
    node.getAllTasks().forEach(task => {
      if (/PreBuild|PackageHap|SignHap|assembleHap/i.test(task.getName())) task.beforeRun(() => gate.projectTrust(__dirname));
      if (/assembleHap/i.test(task.getName())) task.afterRun(() => gate.checkOutputs(__dirname, node.getNodeDir().getPath()));
    });
  });
});
hvigor.buildFinished(result => {
  if (packaging && !result.getError()) gate.checkOutputs(__dirname, __dirname + '/entry');
});

export default {
  system: appTasks,
  plugins: []
}
