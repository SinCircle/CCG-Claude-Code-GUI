<script lang="ts">
  import { parallels, restingGlobe, rotation } from './globe'
  import { writeTool } from './streamPath'

  let {
    name,
    active = false,
    coasting = false,
  }: {
    name: string
    active?: boolean
    coasting?: boolean
  } = $props()
  const playing = $derived(active || coasting)
</script>

{#snippet smallLens()}
  <g class="motion finder">
    <circle cx="10.25" cy="10.25" r="3" />
    <path d="m12.4 12.4 1.35 1.35" />
  </g>
{/snippet}

<svg
  class="tool-icon"
  class:active
  class:coasting
  class:playing
  data-tool={name}
  width="16"
  height="16"
  viewBox="0 0 16 16"
  fill="none"
  stroke="currentColor"
  stroke-width="1"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if name === 'Bash' || name === 'Shell' || name === 'PowerShell'}
    {@const ps = name === 'PowerShell'}
    <!-- Shear the complete terminal about its centre. Each row travels
         parallel to its side walls, with no independent sideways easing. -->
    <g class="terminal" transform={ps ? 'translate(8 8) skewX(-13) translate(-8 -8)' : undefined}>
      {#if ps}
        <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.75" />
        <path d="M4.5 5.5 7 8l-2.5 2.5" />
        <path class="rest" d="M8.5 10.5h3" />
      {:else}
        <rect x="1.5" y="2.5" width="13" height="11" rx="2.5" />
        <path d="M4.25 5.75 6.5 8l-2.25 2.25" />
        <path class="rest" d="M8.5 10.25h3.25" />
      {/if}
      {#if playing}
        <g class="terminal-window">
          <g class="motion commands">
            <path class="motion leave" d={ps ? 'M8.5 6.375h2' : 'M8.5 6.375h2.5'} />
            <path class="motion lift" d={ps ? 'M8.5 9.625h3' : 'M8.5 9.625h3.75'} />
            <path class="motion arrive" d={ps ? 'M8.5 12.875h2' : 'M8.5 12.875h2.5'} />
            <path class="motion enter" d={ps ? 'M8.5 16.125h3' : 'M8.5 16.125h3.75'} />
          </g>
        </g>
      {/if}
    </g>
  {:else if name === 'Read' || name === 'Image'}
    {#if name === 'Image'}
      <rect x="1.5" y="1.5" width="13" height="13" rx="2" />
      <circle cx="5.75" cy="5.75" r="1.5" />
      <path d="m4 14.5 6.25-6.25a1.4 1.4 0 0 1 2 0L14.5 10.5" />
    {:else}
      <path
        d="M4 1.5h5.5l4 4V13a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 13V3A1.5 1.5 0 0 1 4 1.5ZM9.5 1.5v3a1 1 0 0 0 1 1h3"
      />
      <path d="M5.5 6.5h2M5.5 9h5m-5 2.5h3.5" />
    {/if}
    <path class="motion trace" />
  {:else if name === 'Memory'}
    <path d="M2.5 13V3.5a2 2 0 0 1 2-2h9v10H4a1.5 1.5 0 0 0 0 3h9.5M5.5 1.5v10m7 0v3" />
    <path class="motion bookmark" d="M7.5 1.5V8.5L9.5 6.75L11.5 8.5V1.5" />
  {:else if name === 'Files'}
    <path d="M5 2.5q.4-1 1.5-1H13q1.5 0 1.5 1.5v7q0 1.1-1.5 1.5" />
    <rect x="1.5" y="4.5" width="9.5" height="10" rx="1.5" />
    <g class="sheets"><path class="motion sheet" d="M4 8h4.5M4 11h3M4 14h4.5M4 17h3" /></g>
  {:else if writeTool(name)}
    {#if name === 'Write'}
      <path d="M1.5 3.5h6m-6 3H5" />
    {:else if name === 'NotebookEdit'}
      <path d="M8.5 1.5H4Q2.5 1.5 2.5 3v10q0 1.5 1.5 1.5h8M1 4.5h3M1 8h3M1 11.5h3" />
    {:else}
      <path d="M8.5 1.5H3q-1.5 0-1.5 1.5v10q0 1.5 1.5 1.5h9q1.5 0 1.5-1.5v-3" />
      {#if name === 'MultiEdit'}<path d="M4 4.5h3M4 7h1" />{/if}
    {/if}
    <path class="motion ink" pathLength="1" d="M4.5 12Q5.5 9.3 6.2 11.25T7.5 11" />
    <path class="motion pen" d="m7.5 11 .6-2.6 4.6-4.6a1.42 1.42 0 0 1 2 2l-4.6 4.6zM11.5 6l2 2" />
  {:else if name === 'Grep'}
    <path d="M1.5 2.25H14M1.5 5.75H4.5M1.5 9.25H3.5M1.5 12.75H5" />
    <g class="motion lookup">
      <circle cx="9.25" cy="9" r="3.25" />
      <path d="m11.55 11.3 2.2 2.2" />
      <path class="motion match" d="M7.75 9h3" stroke-linecap="butt" pathLength="1" />
    </g>
  {:else if name === 'Search'}
    <g class="motion lens">
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.2 10.2 3.05 3.05" />
    </g>
  {:else if name === 'Glob'}
    <path d="M4.5 13.5H3A1.5 1.5 0 0 1 1.5 12V4A1.5 1.5 0 0 1 3 2.5h3l2 2h5q1.5 0 1.5 1.5v.5" />
    {@render smallLens()}
  {:else if name === 'ToolSearch'}
    <rect x="1.5" y="1.5" width="4" height="4" rx="1" />
    <path d="M8.5 4.5v-2q0-1 1-1h2q1 0 1 1v2M4.5 8.5h-2q-1 0-1 1v2q0 1 1 1h2" />
    {@render smallLens()}
  {:else if name === 'WebSearch'}
    <g class="sphere" stroke-linecap="butt">
      <path d={parallels} />
      <path class="motion globe" d={restingGlobe} style={playing ? rotation() : undefined} />
    </g>
    <circle cx="8" cy="8" r="6.5" />
  {:else if name === 'WebFetch'}
    <path d="M4 12.5h-.5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H12M1.5 5.5h13" />
    <circle cx="4" cy="3.5" r=".65" fill="currentColor" stroke="none" />
    <g class="downloads">
      <path class="motion download" d="M8 8V14M5.75 11.75 8 14 10.25 11.75" />
    </g>
  {:else if name === 'Workflow'}
    <rect x="1" y="6" width="4" height="4" rx="1" />
    <rect x="10.5" y="1.5" width="4.5" height="4" rx="1" />
    <rect x="10.5" y="10.5" width="4.5" height="4" rx="1" />
    <path d="M5 8h2.5m3-4.5H9Q7.5 3.5 7.5 5v6q0 1.5 1.5 1.5h1.5" />
    <circle class="motion branch upper" r="1.35" fill="currentColor" stroke="none" />
    <circle class="motion branch lower" r="1.35" fill="currentColor" stroke="none" />
  {:else if name === 'Agent' || name === 'Task'}
    <path d="M8 4.5v-2M1 8v2m14-2v2" />
    <circle cx="8" cy="2" r=".75" fill="currentColor" />
    <rect x="2.5" y="4.5" width="11" height="9" rx="2.75" />
    <path class="motion eyes" d="M6 8v2m4-2v2" />
  {:else if name === 'ListAgents' || name === 'ListPeers'}
    <rect x="1.25" y="5" width="8.5" height="7.75" rx="2.25" />
    <path d="M5.5 5V2.75M4 8.25v1.25m3-1.25v1.25" />
    <circle cx="5.5" cy="2.5" r=".75" fill="currentColor" />
    <g class="roster-window">
      <path
        class="motion roster"
        d="M11.75 5H15M11.75 8.5H13.5M11.75 12H15M11.75 15.5H13.5M11.75 19H15"
      />
    </g>
  {:else if name === 'AskUserQuestion'}
    <path
      d="M4 3.25h6.5a2.5 2.5 0 0 1 2.5 2.5v4.5a2.5 2.5 0 0 1-2.5 2.5H7l-3 2v-2a2.5 2.5 0 0 1-2.5-2.5v-4.5A2.5 2.5 0 0 1 4 3.25Z"
    />
    <path d="M5.6 6.45C5.75 4.6 9 4.6 9 6.4C9 7.65 7.3 7.6 7.3 8.8" />
    <circle cx="7.3" cy="10.8" r=".64" stroke="none" fill="currentColor" />
    <path class="motion attention" d="M10.5 2.75 11.75 1.25M12.5 3.75 14.5 2.75" pathLength="2" />
  {:else if name.endsWith('PlanMode')}
    <path d="m1.5 3.5 4-1.75 5 1.75 4-1.75v10.75l-4 1.75-5-1.75-4 1.75zM5.5 1.75v3.5m5 5.5v3.5" />
    <path class="motion route" pathLength="1" d="M3.5 10.25 6.25 7.5l2.5 1.5 3.5-3.5" />
    <path class="motion north" pathLength="2" d="M9.75 5.5h2.5V8" />
  {:else if name.startsWith('Task') || name === 'TodoWrite'}
    <path d="M5.5 2.5H4Q2.5 2.5 2.5 4v9q0 1.5 1.5 1.5h8q1.5 0 1.5-1.5V4q0-1.5-1.5-1.5h-1.5" />
    <rect x="5.5" y="1.5" width="5" height="3" rx="1" />
    {#if name === 'TaskCreate'}
      <path d="M5.25 9.5h5.5M8 6.75v5.5" />
      <path class="motion expand" d="M8 9.5v-3.75M8 9.5h3.75M8 9.5v3.75M8 9.5H4.25" pathLength="4" />
    {:else if name === 'TaskStop'}
      <rect class="motion stop" pathLength="1" x="5.5" y="7" width="5" height="5" rx=".75" />
    {:else if name === 'TaskList' || name === 'TaskGet' || name === 'TaskOutput'}
      <g class="task-window">
        <path class="motion output" d="M5.5 7.5h5M5.5 10h3M5.5 12.5h5M5.5 15h3M5.5 17.5h5" />
      </g>
    {:else}
      <path class="motion tick" pathLength="1" d="m5 9.5 2 2 4-4.5" />
    {/if}
  {:else if name === 'Monitor'}
    <g class="scope">
      <path class="motion pulse" d="M1 8.5h3l2-6 3 11 2-7 1.5 2H17l2-6 3 11 2-7 1.5 2H28" />
    </g>
  {:else if name === 'Skill'}
    <path
      d="M8 4c-2-1.2-4.25-1.6-6.5-1.2V12c2.25-.4 4.5 0 6.5 1.2 2-1.2 4.25-1.6 6.5-1.2V2.8C12.25 2.4 10 2.8 8 4v9.2"
    />
    <path class="motion page" />
  {:else if name.startsWith('mcp__') || name === 'MCP'}
    <!-- Interlocked MCP strokes on a 16 px grid. The centre join stays
         fixed while a short break travels along each continuous strand. -->
    <g class="protocol">
      <path
        class="motion strand"
        pathLength="1"
        d="M2 7.6 7.5 2.1a1.945 1.945 0 0 1 2.75 2.75L6.125 8.975"
      />
      <path
        class="motion strand return"
        pathLength="1"
        d="M11.625 6.225 7.5 10.35A1.945 1.945 0 0 1 4.75 7.6L8.875 3.475"
      />
      <path
        class="motion strand outbound"
        pathLength="1"
        d="M10.25 4.85A1.945 1.945 0 0 1 13 7.6l-4.9 4.9q-.5.5 0 1l1.05 1.05"
      />
    </g>
  {:else if name === 'Retry'}
    <g class="motion retry">
      <path d="M2.3 6A6 6 0 0 1 13.5 6M13.5 3.65V6h-3.25" />
      <path d="M13.7 10A6 6 0 0 1 2.5 10M2.5 12.35V10h3.25" />
    </g>
  {:else}
    <path d="M4.25 3h-1.5q-1 0-1 1v8q0 1 1 1h1.5m7.5 0h1.5q1 0 1-1V4q0-1-1-1h-1.5" />
    <g class="sheets"><path class="motion sheet" d="M5 8h6M5 11h4M5 14h6M5 17h4" /></g>
  {/if}
</svg>

<style>
  svg.tool-icon {
    display: block;
    flex: none;
    stroke-width: 1;
  }
  .branch,
  .expand,
  .attention,
  .terminal-window {
    display: none;
  }
  /* Clip the incoming copies against the icon, independently of the moving ink. */
  .scope {
    clip-path: inset(0 1.25px) view-box;
  }
  .sphere {
    clip-path: circle(6.25px at 8px 8px) view-box;
  }
  .downloads {
    clip-path: inset(7px 0 1px) view-box;
  }
  .sheets {
    clip-path: inset(6.5px 0 3.5px 0) view-box;
  }
  .roster-window {
    clip-path: inset(3.25px 0 2.25px 0) view-box;
  }
  .task-window {
    clip-path: inset(6.25px 0 2.25px 0) view-box;
  }

  @media (prefers-reduced-motion: no-preference) {
    .playing .motion {
      animation-duration: 1.8s;
      animation-timing-function: cubic-bezier(0.4, 0.14, 0.23, 0.98);
      animation-iteration-count: infinite;
    }
    .playing .rest {
      display: none;
    }
    .playing .terminal-window {
      display: block;
      clip-path: inset(4px 0 4px 0) view-box;
    }
    .playing .terminal-window path {
      transform-origin: 8.5px 0;
    }
    .playing .terminal-window .motion {
      animation-timing-function: cubic-bezier(0.5, 0.1, 0.22, 0.97);
    }
    .playing .commands {
      animation-name: commands;
    }
    .playing .leave {
      animation-name: leave;
    }
    .playing .lift {
      animation-name: lift;
    }
    .playing .arrive {
      animation-name: arrive;
    }
    .playing .enter {
      animation-name: enter;
    }
    svg.playing:has(> .trace) {
      overflow: visible;
    }
    .playing .trace {
      d: path('M-1 8H17');
      stroke-linecap: butt;
      transform-origin: center;
      animation-name: scan;
    }
    .playing .bookmark {
      animation-name: bookmark;
      animation-delay: -0.45s;
      animation-timing-function: cubic-bezier(0.24, 0.32, 0.24, 0.97);
    }
    .playing .sheet {
      --travel: -6px;
      animation-name: scroll;
    }
    .playing .pen,
    .playing .branch {
      offset-anchor: 0 0;
      offset-rotate: 0deg;
      animation-name: follow;
    }
    .playing .pen {
      offset-path: path('M-3 1Q-2 -1.7 -1.3 .25T0 0C-.25 -1.5 -3.5 -.8 -3 1Z');
    }
    .playing .ink {
      stroke-linecap: butt;
      stroke-dasharray: 1;
      animation-name: write;
    }
    .playing .lookup,
    .playing .lens,
    .playing .finder,
    .playing .eyes {
      --radius: 0.85px;
      animation-timing-function: cubic-bezier(0.45, 0.19, 0.45, 0.83);
      animation-name: search;
    }
    .playing .lens {
      --radius: 1px;
    }
    .playing .lookup {
      transform-origin: 0 0;
      translate: -0.3px -0.35px;
    }
    .playing .eyes {
      --radius: 0.8px;
    }
    .playing .match {
      stroke-dasharray: 0.9 1.1;
      animation-name: highlight;
    }
    .playing .globe {
      animation-name: longitude;
    }
    .playing .branch {
      display: block;
      animation-name: signal;
      animation-timing-function: cubic-bezier(0.4, 0.1, 0.4, 0.94);
    }
    .playing .route,
    .playing .tick {
      stroke-dasharray: 1 1;
      animation-timing-function: cubic-bezier(0.42, 0.04, 0.26, 0.98);
    }
    .playing .tick {
      animation-name: draw;
    }
    .playing .route {
      animation-name: route;
      stroke-linecap: butt;
    }
    .playing .north {
      animation-name: north;
      stroke-linecap: butt;
    }
    .playing .download {
      animation-name: download;
      /* Start with a fully visible arrow halfway through the shared cycle. */
      animation-delay: -0.9s;
      animation-timing-function: cubic-bezier(0.2, 0.6, 0.4, 0.9);
    }
    .playing .pulse {
      --travel: -13px;
      animation-name: heartbeat;
      animation-timing-function: cubic-bezier(0.4, 0.22, 0.58, 0.8);
    }
    .playing .upper {
      offset-path: path('M3 8H6Q7.5 8 7.5 6.5V5Q7.5 3.5 9 3.5H12.75');
    }
    .playing .lower {
      offset-path: path('M3 8H6Q7.5 8 7.5 9.5V11Q7.5 12.5 9 12.5H12.75');
    }
    .playing .roster {
      --travel: -7px;
      animation-name: scroll;
    }
    .playing .attention,
    .playing .expand {
      display: block;
      stroke-linecap: butt;
      stroke-dasharray: 0.58 1.42;
      animation-name: radiate;
      animation-timing-function: cubic-bezier(0.42, 0.07, 0.2, 0.97);
    }
    .playing .strand {
      stroke-dasharray: 0.82 0.18;
      animation-name: flow;
      animation-timing-function: cubic-bezier(0.38, 0.2, 0.32, 0.94);
    }
    .playing .strand.return {
      animation-delay: -1.2s;
    }
    .playing .strand.outbound {
      animation-delay: -0.6s;
    }
    .playing .stop {
      stroke-dasharray: 0.81 0.19;
      animation-name: flow;
    }
    .playing .output {
      --travel: -5px;
      animation-name: scroll;
    }
    .playing .page {
      animation-name: turn;
    }
    .playing .retry {
      animation-name: retry;
      animation-timing-function: cubic-bezier(0.48, 0.12, 0.3, 0.96);
      transform-origin: 8px 8px;
    }
  }

  /* Every line rides the same track. Only its length changes at the edges. */
  @keyframes commands {
    from {
      transform: translateY(0);
    }
    50% {
      transform: translateY(-3.25px);
    }
    to {
      transform: translateY(-6.5px);
    }
  }
  @keyframes leave {
    from {
      transform: scaleX(1);
    }
    19%,
    to {
      transform: scaleX(0);
    }
  }
  @keyframes lift {
    from,
    50% {
      transform: scaleX(1);
    }
    69%,
    to {
      transform: scaleX(0);
    }
  }
  @keyframes arrive {
    from,
    21% {
      transform: scaleX(0);
    }
    50%,
    to {
      transform: scaleX(1);
    }
  }
  @keyframes enter {
    from,
    71% {
      transform: scaleX(0);
    }
    to {
      transform: scaleX(1);
    }
  }
  @keyframes heartbeat {
    to {
      transform: translateX(var(--travel));
    }
  }
  @keyframes draw {
    from {
      stroke-dashoffset: 1;
    }
    65% {
      stroke-dashoffset: 0;
    }
    to {
      stroke-dashoffset: -1;
    }
  }
  /* Hold the completed route while the two arms draw from its tip. */
  @keyframes route {
    from {
      stroke-dashoffset: 1;
    }
    52%,
    74% {
      stroke-dashoffset: 0;
    }
    to {
      stroke-dashoffset: -1;
    }
  }
  @keyframes north {
    from,
    52%,
    to {
      stroke-dasharray: 0 4;
      stroke-dashoffset: -1;
    }
    65%,
    82% {
      stroke-dasharray: 2 4;
      stroke-dashoffset: 0;
    }
  }
  /* The head and shaft share a tip. Fold both into the edge before the next pass. */
  @keyframes download {
    from {
      d: path('M8 6.5V6.5M8 6.5 8 6.5 8 6.5');
    }
    24% {
      d: path('M8 7.75V12.25M5.75 10 8 12.25 10.25 10');
      animation-timing-function: cubic-bezier(0.35, 0.29, 0.65, 0.71);
    }
    76% {
      d: path('M8 8.5V14.5M5.75 12.25 8 14.5 10.25 12.25');
      animation-timing-function: cubic-bezier(0.6, 0.1, 0.8, 0.4);
    }
    to {
      d: path('M8 15.5V15.5M8 15.5 8 15.5 8 15.5');
    }
  }
  @keyframes scroll {
    to {
      transform: translateY(var(--travel));
    }
  }
  @keyframes scan {
    from {
      transform: translateY(-8.5px) scaleX(0);
    }
    14% {
      transform: translateY(-7.5px) scaleX(1);
    }
    86% {
      transform: translateY(7.5px) scaleX(1);
    }
    to {
      transform: translateY(8.5px) scaleX(0);
    }
  }
  @keyframes bookmark {
    from {
      d: path('M7.5 1.5V1.5L9.5 1.5L11.5 1.5V1.5');
    }
    70% {
      d: path('M7.5 1.5V8.5L9.5 6.75L11.5 8.5V1.5');
      opacity: 1;
      animation-timing-function: ease-in;
    }
    to {
      d: path('M7.5 1.5V10L9.5 8.25L11.5 10V1.5');
      opacity: 0;
    }
  }
  @keyframes signal {
    from {
      offset-distance: 0%;
      r: 0;
    }
    22%,
    76% {
      r: 1.45px;
    }
    to {
      offset-distance: 100%;
      r: 0;
    }
  }
  @keyframes radiate {
    from {
      stroke-dashoffset: 0.58;
    }
    to {
      stroke-dashoffset: -1.42;
    }
  }
  @keyframes follow {
    to {
      offset-distance: 100%;
    }
  }
  @keyframes write {
    from {
      stroke-dashoffset: 1;
    }
    to {
      stroke-dashoffset: -1;
    }
  }
  @keyframes highlight {
    from {
      stroke-dashoffset: 0.9;
    }
    to {
      stroke-dashoffset: -1.1;
    }
  }
  @keyframes search {
    from {
      transform: rotate(0deg) translateX(var(--radius)) rotate(0deg);
    }
    to {
      transform: rotate(360deg) translateX(var(--radius)) rotate(-360deg);
    }
  }
  /* Each segment continues the angular speed in globe.ts. With x controls at
     1/3 and 2/3, its end slopes are the boundary speeds divided by its mean. */
  @keyframes longitude {
    0% {
      d: var(--longitude-0);
      animation-timing-function: cubic-bezier(0.33333, 0.31282, 0.66667, 0.62595);
    }
    6.25% {
      d: var(--longitude-1);
      animation-timing-function: cubic-bezier(0.33333, 0.27544, 0.66667, 0.59616);
    }
    12.5% {
      d: var(--longitude-2);
      animation-timing-function: cubic-bezier(0.33333, 0.27156, 0.66667, 0.59922);
    }
    18.75% {
      d: var(--longitude-3);
      animation-timing-function: cubic-bezier(0.33333, 0.28066, 0.66667, 0.6126);
    }
    25% {
      d: var(--longitude-4);
      animation-timing-function: cubic-bezier(0.33333, 0.29251, 0.66667, 0.62689);
    }
    31.25% {
      d: var(--longitude-5);
      animation-timing-function: cubic-bezier(0.33333, 0.30425, 0.66667, 0.64003);
    }
    37.5% {
      d: var(--longitude-6);
      animation-timing-function: cubic-bezier(0.33333, 0.31542, 0.66667, 0.65196);
    }
    43.75% {
      d: var(--longitude-7);
      animation-timing-function: cubic-bezier(0.33333, 0.32619, 0.66667, 0.66307);
    }
    50% {
      d: var(--longitude-8);
      animation-timing-function: cubic-bezier(0.33333, 0.33693, 0.66667, 0.67381);
    }
    56.25% {
      d: var(--longitude-9);
      animation-timing-function: cubic-bezier(0.33333, 0.34804, 0.66667, 0.68458);
    }
    62.5% {
      d: var(--longitude-10);
      animation-timing-function: cubic-bezier(0.33333, 0.35997, 0.66667, 0.69575);
    }
    68.75% {
      d: var(--longitude-11);
      animation-timing-function: cubic-bezier(0.33333, 0.37311, 0.66667, 0.70749);
    }
    75% {
      d: var(--longitude-12);
      animation-timing-function: cubic-bezier(0.33333, 0.3874, 0.66667, 0.71934);
    }
    81.25% {
      d: var(--longitude-13);
      animation-timing-function: cubic-bezier(0.33333, 0.40078, 0.66667, 0.72844);
    }
    87.5% {
      d: var(--longitude-14);
      animation-timing-function: cubic-bezier(0.33333, 0.40384, 0.66667, 0.72456);
    }
    93.75% {
      d: var(--longitude-15);
      animation-timing-function: cubic-bezier(0.33333, 0.37405, 0.66667, 0.68718);
    }
    100% {
      d: var(--longitude-16);
    }
  }
  @keyframes retry {
    to {
      transform: rotate(180deg);
    }
  }
  @keyframes flow {
    to {
      stroke-dashoffset: -1;
    }
  }
  @keyframes turn {
    from {
      d: path('M8 4Q11 2 14.5 2.8V12Q11 11.2 8 13.2');
    }
    to {
      d: path('M8 4Q5 2 1.5 2.8V12Q5 11.2 8 13.2');
    }
  }
</style>
