# Turn index.html into the teaser page for brand/promo/make-teaser.sh: the startup splash plus a
# tagline, two rounds of tile hops with a play-button pulse, and a fade back to the empty stage.
undef $/; $_ = <STDIN>;
my $style = <<'CSS';
      /* GIF only: tagline, idle hops and fade-out. */
      .gif-tag { position: absolute; left: 0; right: 0; top: calc(50% + 190px); text-align: center; color: #B9BCC4; font: 500 44px Inter, sans-serif; letter-spacing: .5px; opacity: 0; }
      #boot-splash.play .gif-tag { animation: gif-tag 600ms cubic-bezier(.2,.8,.3,1) 2050ms both; }
      @keyframes gif-tag { from { opacity: 0; transform: translateY(16px); } to { opacity: 1; transform: translateY(0); } }
      #boot-splash.play .bs-tile-a { animation: bs-tile 390ms linear 270ms both, gif-hop 2400ms ease-in-out 2700ms 2; }
      #boot-splash.play .bs-tile-b { animation: bs-tile 390ms linear 660ms both, gif-hop 2400ms ease-in-out 2820ms 2; }
      #boot-splash.play .bs-tile-c { animation: bs-tile 390ms linear 465ms both, gif-hop 2400ms ease-in-out 2940ms 2; }
      @keyframes gif-hop { 0%, 22%, 100% { transform: translateY(0); } 9% { transform: translateY(-26px) rotate(-3deg); } 15% { transform: translateY(4px); } }
      #boot-splash.play .bs-play { animation: bs-play 315ms cubic-bezier(.3,1.6,.5,1) 926ms both, gif-pulse 2400ms ease-in-out 2700ms 2; }
      @keyframes gif-pulse { 0%, 26%, 44%, 100% { transform: scale(1); } 35% { transform: scale(1.12); } }
      .gif-fade { position: absolute; top: 0; right: 0; bottom: 0; left: 0; }
      #boot-splash.play .gif-fade { animation: gif-out 600ms ease-in 7400ms both; }
      @keyframes gif-out { from { opacity: 1; } to { opacity: 0; } }
CSS
s{</style>}{$style    </style>};
s{(<div id="boot-splash" aria-hidden="true">\n)}{$1<div class="gif-fade">\n};
s{(      </div>\n    </div>\n    <script>)}{      </div>\n      <div class="gif-tag">An independent Silo client for LG TVs</div>\n      </div>\n    </div>\n    <script>};
print;
