"""Author the seven scene examples. Outputs stay beside this script."""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
specs = {
'path': dict(title='One HTTPS request reaches its pod', scheme='light',
 basis='Still 1 · k3s topology and addresses illustrative',
 intro='The exact host, addresses and ports from style-board still 1. DNS is a lookup; Traefik sends directly to a selected pod endpoint.',
 scene="ReplayScenes.path({id:'request', draw:ReplayScenes.samples.path})",
 beats=[
 ('overview','Find the host','First, follow the browser request for the shop host. The board keeps the browser, routing records, and three populated machines visible. These addresses are illustrative.'),
 ('https','Connect on 443','The browser uses the DNS answer, then {change1}connects to the load balancer on the HTTPS port. DNS answers the lookup. It does not forward the application request.'),
 ('ingress','Read the hostname','The request {change2}reaches Traefik, the ingress controller. Its rule maps the shop host to the shop service. Both stay on the same board.'),
 ('endpoint','Select one endpoint','Traefik {change3}selects one pod from the service endpoints. The service record names two possible destinations. The record itself is not a network hop.'),
 ('pod','Reach port 8080','The request {change4}arrives at the pod on node two. Its address and application port are written on that pod. The other replica stays idle.'),
 ('recap','Recap: one destination','Quick recap. DNS resolved the host. The load balancer reached ingress, and ingress selected a pod endpoint. The request ended at the application port on node two.')]),
'amount': dict(title='The cache is four times thicker without grouped heads',scheme='dark',
 basis='Still 3 · Llama 3.1 8B config · illustrative 8,000-token chat',
 intro='A key/value cache holds the attention vectors for earlier tokens. The slabs share a footprint; their thickness shows 8 versus 32 KV heads.',
 scene="ReplayScenes.amount({id:'cache', draw:ReplayScenes.samples.amount})",
 beats=[
 ('overview','One chat occupies memory','First, follow one chat of eight thousand tokens on Llama. Its key and value vectors occupy the slab. The head grid and layers give that memory a visible structure.'),
 ('slice','One token adds a slice','Each token {change1}adds one hundred twenty eight kibibytes. That is two sets, thirty two layers, eight cached heads, and one hundred twenty eight numbers per head, at two bytes each.'),
 ('heads','Remove grouped sharing','Now {change2}give all thirty two query heads separate cached heads. The token count and layer count stay fixed. Only thickness changes, from eight heads to thirty two.'),
 ('recap','Recap: a physical ratio','Quick recap. The same chat needs about one gigabyte with grouped heads, or about four without that sharing. The second slab is exactly four times thicker.')]),
'loop': dict(title='A training step returns to the same model',scheme='dark',
 basis='Still 4 · illustrative points; all weights and errors computed',
 intro='The fit uses (1, 2), (2, 4), (3, 5), y = wx, and a learning rate of 0.05. Each circuit predicts, measures squared error, reads its slope, and updates w.',
 scene="ReplayScenes.loop({id:'training', draw:ReplayScenes.samples.loop})",
 values=[1,2,3,4,7],
 beats=[
 ('overview','One fit, four operations','First, fit the same three data points. The model predicts a line. The squared gaps become the loss. Reading its slope tells the update which way to move.'),
 ('loss','Measure the squared gaps','The loop {change1}reaches the error calculation. Each column has the height of one squared gap. Their mean is fifteen at the initial weight of zero.'),
 ('slope','Read the loss slope','Next, {change2}read the slope of the error curve. A negative slope means moving right reduces the error. This is a calculation on the same three points.'),
 ('update','Change the weight','The update {change3}multiplies that slope by the learning rate and subtracts it. The weight moves from zero to about zero point eight three. The data does not change.'),
 ('return','Return to the model','Now {change4}return to the model. The second circuit uses the new weight. Its line moves closer to the points, and the mean squared error drops.'),
 ('again','The same cycle runs again','The same operations {change5}produce another update. The weight moves to about one point two eight. The loop keeps the model, the data, and the learning rate fixed.'),
 ('recap','Recap: same actors, new state','Quick recap. A training step predicts, measures, and updates. Returning to the same model starts another step with a changed weight. The data stays in place.')]),
 'transform':dict(title='One weight moves the line and the loss',scheme='dark',
 basis='Still 4 · computed from (1,2), (2,4), (3,5); rounded to 0.01',
 intro='The model y = wx changes on the left. The same weight moves along the loss curve on the right. Both plots use the exact fractions before rounding.',
 scene="ReplayScenes.transform({id:'descent', draw:ReplayScenes.samples.transform})",
 beats=[
 ('overview','Start from the three points','First, locate the three points and the model line at zero. Each vertical gap is an error. The curve on the right gives their mean squared error for each possible weight.'),
 ('first','The first update changes the object','The first update {change1}moves the weight to five sixths. The line rotates toward the points. The ball follows the loss curve downward, and the three error gaps shrink.'),
 ('second','Use the slope again','A second update {change2}uses the new slope, about minus eight point eight nine. The weight reaches twenty three eighteenths. The error drops again, to about one point three two.'),
 ('recap','Recap: one change, two views','Quick recap. One weight controls both views. The line, the three gaps, and the ball change together. The formula names the update after the movement makes its effect visible.')]),
 'zoom-levels':dict(title='Follow a request from the cluster to the file',scheme='light',
 basis='Illustrative web API · memory split illustrative',
 intro='The path of one request to an illustrative web API: cluster, 16 GiB node, 4 GiB pod, container, process tree, and /data/report.json. Memory proportions are illustrative, not a cluster measurement.',
 scene="ReplayScenes['zoom-levels']({id:'sandbox', levels:ReplayScenes.samples.levels})",
 values=[1,2,3,4,5],
 beats=[
 ('overview','Locate the app pool','First, locate the app pool inside a demo cluster. The machine contains the pod that will serve the request. The top strip keeps our place as the camera moves inward.'),
 ('node','See the memory split','Move {change1}into the node. Its sixteen gibibytes split into a machine reservation, system pods, two app pods, and free memory. Every segment uses the same memory scale. The figures are illustrative.'),
 ('pod','Locate the four GiB pod','Now move {change2}into one app pod. Its memory request and limit are both four gibibytes. The reservation is not measured memory use.'),
 ('vm','Cross the container wall','Move {change3}into the container in this pod. Its limits surround the server processes. It shares the kernel of the machine.'),
 ('process','Follow the parent processes','The camera {change4}follows the process tree. Init starts the server. The server starts a worker, and the worker runs the handler. The handler writes the report file under the data directory.'),
 ('file','Locate the file on disk','Move {change5}to the file tree. The report file belongs under the data directory on disk. When the pod is deleted, this disk and the file go with it.'),
 ('recap','Recap: return to its machine','Quick recap. We crossed the cluster, node, pod, container, process tree, and file tree. The camera now returns to the same machine. The top strip shows the route.')]),
 'compare':dict(title='Replace five review calls with three code checks',scheme='light',
 basis='Illustrative document summarizer · old maximum review path vs its removal · not a live cost measurement',
 intro='The old successful path can use a summary, three judges and two rewrites. The replacement keeps the summary and uses three code checks. A dollar mark means one billable call, not an equal dollar amount.',
 scene="ReplayScenes.compare({id:'calls', labels:['Before · review loop','After · code checks'],base:{reviews:5},change:{key:'reviews',value:0},draw:ReplayScenes.samples.comparePanel})",
 beats=[
 ('overview','Keep the source and summary fixed','First, compare the same source document and summary. Both pictures start with the old review loop. Each dollar mark is one billed model call, with no claim that their prices are equal.'),
 ('checks','Change the review mechanism','On the right, {change1}replace the three judges and two rewrites with code checks. The summary remains a model call. The checks reject a missing title, empty text, and truncated answers.'),
 ('recap','Recap: count the calls','Quick recap. The illustrated old path uses six model calls. The new successful path uses one summary call and three code checks. Those checks do not prove factual accuracy.')]),
 'real-artifact':dict(title='Trace call_1 from the provider payload to the row',scheme='light',
 basis='Illustrative payload in the shape of the OpenAI Responses API · sample tool_calls row',
 intro='The illustrative payload uses fc_1 for the provider item and call_1 for tool pairing. The table shows matching fields of a sample database schema. This is a projection of the payload, not an observed database insert.',
 scene="ReplayScenes['real-artifact']({id:'payload', draw:ReplayScenes.samples.artifact})",
 beats=[
 ('overview','Read the real tool payload','First, inspect an illustrative tool call for the command that prints a greeting. The provider item and tool pairing have different identifiers. The adjacent row shows fields from a sample database schema.'),
 ('name','Keep the canonical tool name','The {change1}name becomes the tool name in the row. The tool pairing identifier stays the same. The outer provider item identifier is a separate value.'),
 ('input','Decode the arguments','Next, {change2}decode the argument string into structured input. The command text stays unchanged. The table shows a projection of the payload, not evidence that a live insert happened.'),
 ('recap','Recap: identity links the evidence','Quick recap. The call identifier links provider evidence and our storage. The command name and decoded input survive normalization. Reading the payload beside the row makes those links inspectable.')])
}

style='''
:root {--data:#28659b;--value:#7562a5;--quantity:#b78516;--cost:#ad5662;--result:#438467;--slab:#c8dcea;}
:root[data-theme="dark"] {--data:#73aed4;--value:#aca1cf;--quantity:#e2c56e;--cost:#da8392;--result:#81b99d;--slab:#2b465b;}
svg.world text {font-weight:400;}
.mapscroll svg {min-width:0;}
.wrap {gap:28px;}
'''
for name,spec in specs.items():
 beats=[];steps=[];moves=[];change=0
 for i,(bid,title,line) in enumerate(spec['beats']):
  kind='signpost' if i==0 else 'recap' if bid=='recap' else 'reveal'
  beat=dict(id=bid,chapter=title,part='example',kind=kind,lines=[line])
  if kind=='reveal':beat['hold_s']=1.2
  if '{change' in line:
   change+=1; value=spec.get('values',list(range(1,20)))[change-1]
   moves.append(f"scene.to(R,R.cue('change{change}'),{value},1.2);")
  beats.append(beat)
  clean=line
  import re
  clean=re.sub(r'\{[^}]+\}','',clean)
  steps.append(dict(title=title,text=clean,basis=spec['basis'],vbasis=spec['basis'],state=[]))
 if name=='zoom-levels':moves.append("scene.to(R,R.bstart('recap'),0,1.2);")
 narration=dict(voice='am_fenrir',speed=.95,target_wpm=145,scheme=spec['scheme'],lead_s=.6,line_gap_s=.18,beat_gap_s=.2,reveal_hold_s=1.2,tail_s=.6,display=[],beats=beats)
 (HERE/(name+'.narration.json')).write_text(json.dumps(narration,indent=2)+'\n')
 html=f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{spec['title']}</title>
<link rel="stylesheet" href="engine.css"><link rel="stylesheet" href="calm.css">
<style>{style}</style>
<script src="engine.js"></script><script src="scenes/core.js"></script><script src="scenes/{name}.js"></script><script src="scenes/sample-worlds.js"></script>
</head><body>
<main id="page" class="wrap"><header class="top"><h1>{spec['title']}</h1><p>{spec['intro']}</p></header>
<section aria-label="Replay"><div id="replay"></div></section>
<p class="src">{spec['basis']}. See {name}.facts.md for values and limits.</p></main>
<svg id="world" class="world" viewBox="0 0 1920 856" role="img" aria-label="{spec['title']}"><g id="cam"></g></svg>
<script id="timing" type="application/json">__TIMING__</script>
<script>
(function(){{
'use strict';
const scene={spec['scene']};
const R=Replay.create({{steps:{json.dumps(steps)},modes:{{example:{{label:'{name}',color:'var(--muted)'}}}},renderExtra:(t,replay)=>scene.render(t,replay)}});
{chr(10).join(moves)}
R.start();
}})();
</script></body></html>
'''
 (HERE/(name+'.html')).write_text(html)
print('Authored seven examples')
