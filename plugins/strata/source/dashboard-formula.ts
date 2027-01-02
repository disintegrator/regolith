// Parse just enough to identify the single referenced query. Allow known unary functions but no cross-query operations or eval.
export function formulaReference(formula: string) {
	if (formula.length > 512 || !/^[\w .+*/()-]+$/.test(formula)) return;
	const tokens = formula.match(/[A-Za-z_]\w*|\d+(?:\.\d+)?|\S/g) ?? [];
	let name: string | undefined;
	let depth = 0;
	let operand = true;
	for (const [index, token] of tokens.entries()) {
		if (operand && tokens[index + 1] === "(" && /^(?:throughput|per_minute|per_second|per_hour)$/.test(token))
			continue;
		if (operand) {
			if (token === "(") {
				if (++depth > 16) return;
				continue;
			}
			if (/^[A-Za-z_]/.test(token)) {
				if (name && token !== name) return;
				name = token;
			} else if (!/^\d/.test(token) || !Number.isFinite(Number(token))) return;
			operand = false;
		} else if (token === ")" && depth > 0) depth--;
		else if (/^[+*/-]$/.test(token)) operand = true;
		else return;
	}
	return !operand && depth === 0 ? name : undefined;
}

/** One query in a portable panel is always the adapter's query0. */
export function safeFormula(value: string): boolean {
	return formulaReference(value) === "query0";
}
