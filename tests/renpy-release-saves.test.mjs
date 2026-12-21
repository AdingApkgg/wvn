import {test} from 'node:test';
import assert from 'node:assert/strict';
import {partition} from '../player-kit/packages/player/src/saves.mjs';
import archived from '../scripts/renpy-plan-a-track-2-receipt.json' with {type:'json'};
import plan from '../scripts/renpy-plan-a-source.json' with {type:'json'};

test('原版与预编译版的同一存档格式沿用旧分区，只有计划中的十五对互通',()=>{
  assert.equal(Object.keys(plan.versions).length,15);
  for(const [versionId,{pilot}] of Object.entries(plan.versions)){
    const old={versionId,pilotId:pilot,profileKey:'qa',saveCompatibilityId:'wvn-v1-'+versionId,engineReleaseId:plan.sourceReleaseId};
    const next={...old,engineReleaseId:plan.targetReleaseId};
    assert.equal(partition(old),partition(next));
    assert.notEqual(partition(old),partition({...next,engineReleaseId:archived.engineReleaseId}));
    for(const change of [{profileKey:'other'},{saveCompatibilityId:'separate'},{pilotId:'different'},
      {versionId:'unlisted'},{engineReleaseId:'unreviewed'}]){
      assert.notEqual(partition(old),partition({...next,...change}));
    }
    for(const change of [{pilotId:'different'},{versionId:'unlisted'},{saveCompatibilityId:'separate'}]){
      assert.notEqual(partition({...old,...change}),partition({...next,...change}));
    }
  }
});
