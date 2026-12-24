import assert from "node:assert/strict";
import test from "node:test";
import { errorMessage, phaseText, pushLocalPreviewArgs, runPush, shortOid } from "../src/sync.ts";

const A = "a".repeat(40);
function fakeInvoke(result) {
  const calls=[];
  const invoke=async(command,args)=>{calls.push([command,args]);if(result instanceof Error)throw result;return result;};
  return {invoke,calls};
}
function fakeListen(order) {
  return async(name,handler)=>{order.push(`listen:${name}`);handler({payload:{operation_id:"other",phase:"transferring",cancellable:true}});handler({payload:{operation_id:"op-1",phase:"preparing",cancellable:true}});return ()=>order.push("unlisten");};
}

test("push listeners install before IPC and clean up on every exit", async()=>{
  const order=[]; const invoke=fakeInvoke({outcome:"pushed"}); const phases=[];
  const report=await runPush(invoke.invoke,fakeListen(order),{path:"/repo"},"op-1",event=>phases.push(event));
  assert.equal(report.outcome,"pushed"); assert.deepEqual(order,["listen:push-progress","unlisten"]);
  assert.deepEqual(phases.map(p=>p.operation_id),["op-1"]);
  const failed=fakeInvoke(new Error("IPC failed"));
  await assert.rejects(runPush(failed.invoke,fakeListen(order),{path:"/repo"},"op-1",()=>{}),/IPC failed/);
  assert.deepEqual(order,["listen:push-progress","unlisten","listen:push-progress","unlisten"]);
});

test("sync presentation preserves unknowns",()=>{
  assert.equal(shortOid(A),A.slice(0,12));
  assert.equal(shortOid(null),"unknown");
  assert.equal(phaseText({phase:"updating_local_state"}),"Updating local tracking state…");
  assert.equal(errorMessage({kind:"security_refusal",message:"blocked safely"}),"blocked safely");
  assert.equal(errorMessage(new Error("IPC failed")),"IPC failed");
});

test("the push preview names the exact ref",()=>{
  assert.deepEqual(pushLocalPreviewArgs("/repo","origin","feature/x","force_with_lease",false,true),{path:"/repo",request:{remote:"origin",destination:"refs/heads/feature/x",mode:"force_with_lease",set_upstream:false,tags:true}});
});
