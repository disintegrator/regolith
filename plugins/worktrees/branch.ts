const adjectives = `amber autumn azure bold brave bright brisk calm
clear clever cool coral crisp curious dark deep
eager early electric emerald fair fast fiery fluffy
foggy fresh gentle golden green happy hidden icy
jade keen kind lazy light lively lucky mellow
misty noble pale patient quiet rapid red rosy
rusty sandy sharp silent silver snowy soft solar
steady still sunny swift tiny violet warm wild`.split(/\s+/u);

const nouns = `acorn badger bay bear birch brook canyon cedar
cliff cloud comet coast crane creek crow dawn
deer delta dune eagle elm falcon fern field
finch forest fox frost grove gull harbor hawk
heron hill lake lark leaf lynx maple meadow
moon moss mountain oak ocean otter owl panda
peak pine pond rabbit raven reef ridge river
seal sky sparrow star stone tiger valley wolf`.split(/\s+/u);

function pick(words: readonly string[]) {
	return words[Math.floor(Math.random() * words.length)];
}

export function randomBranch() {
	return `${pick(adjectives)}-${pick(nouns)}`;
}
