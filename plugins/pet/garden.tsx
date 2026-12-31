import type { Action, mood, stage } from "./game.ts";
import styles from "./pet.module.css";

const ink = "#393048";
const leaf = "#80d350";
const gold = "#ffca54";
const coral = "#ff7880";
const cream = "#fffae1";
const blue = "#75ccff";

// Small, shared sprites for the controls and the creature's reaction.
export function Sprite({ action }: { action: Action }) {
	return (
		<svg aria-hidden="true" width="1.35em" height="1.35em" viewBox="0 0 16 16" shapeRendering="crispEdges">
			<g stroke={ink} strokeWidth="2" paintOrder="stroke">
				{action === "feed" && (
					<>
						<path fill={leaf} d="M7 6V3H4V1H7V3H9V2H12V4H9V6Z" />
						<path fill={coral} d="M4 5H7V6H9V5H12V6H14V11H13V13H11V14H5V13H3V11H2V6H4Z" />
						<path stroke="none" fill={cream} d="M4 7h2v2H4z" />
					</>
				)}
				{action === "wash" && (
					<>
						<path fill={blue} d="M7 2H9V5H11V7H13V12H11V14H5V12H3V7H5V5H7Z" />
						<path stroke="none" fill={cream} d="M5 8h2v3H5z" />
					</>
				)}
				{action === "play" && (
					<>
						<path fill={gold} d="M5 2H11V3H13V5H14V11H13V13H11V14H5V13H3V11H2V5H3V3H5Z" />
						<path stroke="none" fill={coral} d="M3 11h3V9h3V6h2V3h2V5h1V8h-2v3H9v2H6v1H5v-1H3Z" />
						<path stroke="none" fill={cream} d="M5 4h2v2H5z" />
					</>
				)}
				{action === "sleep" && <path fill={gold} d="M6 2H9V4H7V8H9V10H14V12H12V14H5V13H3V11H2V5H4V3H6Z" />}
				{action === "wake" && (
					<path
						fill={gold}
						d="M6 1H10V4H12V3H14V6H12V7H15V10H12V12H13V14H10V12H9V15H6V12H3V13H2V10H4V9H1V6H4V4H3V2H6Z"
					/>
				)}
			</g>
		</svg>
	);
}

function Flower({ x, y, color }: { x: number; y: number; color: string }) {
	return (
		<g transform={`translate(${x} ${y})`}>
			<path fill="#318560" d="M0 0h1v5h2V4h2v2H3v1H1v2H0V6h-3V5h-1V3h2v1h2z" />
			<path fill={color} d="M-1 -3H2V-1H4V2H2V4H-1V2H-3V-1H-1Z" />
			<path fill={gold} d="M-1 0h3v2h-3z" />
		</g>
	);
}

const cloud = "M0 0v-3h3v-2h5v-3h3v-2h8v2h3v4h5v2h2v2z";
const tuft = "M0 0v-2h2v1h2v-2h2v2h-1v1z";
type Mood = ReturnType<typeof mood>;
type Stage = ReturnType<typeof stage>;

function Creature({ face, growth }: { face: Mood; growth: Stage }) {
	const asleep = face === "sleeping";
	const happy = face === "happy";
	const tired = asleep || face === "tired";
	return (
		<g
			transform={`translate(80 62) scale(${growth === "seedling" ? 0.88 : 1} ${asleep ? 0.72 : growth === "seedling" ? 0.88 : 1})`}
		>
			<g className={styles.breathe}>
				<g stroke={ink} strokeWidth="4" paintOrder="stroke">
					<path fill={gold} d="M-12 -6H-3V0H-12ZM3 -6H12V0H3Z" />
					<path fill={leaf} d="M-1 -29v-6h-7v-2h-3v-5h7v2h3v3h2v-4h3v-2h8v5H9v2H6v1H1v6Z" />
					<path
						fill={cream}
						d="M-7 -31H7V-29H11V-26H14V-22H16V-15H18V-8H16V-5H12V-3H-12V-5H-16V-8H-18V-15H-16V-22H-14V-26H-11V-29H-7Z"
					/>
				</g>
				<path fill="#ffe0a0" d="M-18 -12h2v3h4v2h6v1H6v-1h6v-2h4v-3h2v4h-2v3h-4v2h-24v-2h-4v-3h-2Z" />
				<path fill="#ffaba4" d="M-13 -15h5v3h-5ZM8 -15h5v3H8Z" />
				<g fill={ink}>
					{tired ? (
						<path d="M-10 -17h6v2h-6zM4 -17h6v2H4z" />
					) : (
						<g className={styles.blink}>
							<path d="M-9 -21h4v6h-4ZM5 -21h4v6H5Z" />
							<path fill="white" d="M-8 -20h1.5v2H-8ZM6 -20h1.5v2H6Z" />
						</g>
					)}
					{happy ? (
						<>
							<path d="M-4 -16H4v4H2v2h-4v-2h-2Z" />
							<path fill={coral} d="M-2 -13h4v2h-4z" />
						</>
					) : face === "hungry" ? (
						<path d="M-2 -15h4v4h-4z" />
					) : asleep ? (
						<path d="M-2 -14h4v1h-4z" />
					) : (
						<path
							transform={face === "content" ? undefined : "translate(0 -28) scale(1 -1)"}
							d="M-3 -16h2v2h2v-2h2v3H1v1h-2v-1h-2z"
						/>
					)}
				</g>
				{face === "dirty" && <path fill="#a06c51" d="M-12 -25h4v2h-4zM10 -10h4v3h-4zM7 -8h2v2H7z" />}
				{growth === "bloom" && (
					<g transform="translate(0 -46) scale(1.6)">
						<Flower x={0} y={0} color={coral} />
					</g>
				)}
			</g>
		</g>
	);
}

function Memorial() {
	return (
		<g>
			<g stroke="#574967" strokeWidth="3" paintOrder="stroke">
				<path fill="#b7aeca" d="M66 60V36H69V32H73V30H87V32H91V36H94V60Z" />
				<path fill="#e0d2de" d="M66 58V36H69V32H73V30H84V32H88V36H91V58Z" stroke="none" />
				<path fill="#b7aeca" d="M62 58H98V63H62Z" />
			</g>
			<path fill="#fff2df" d="M67 36H70V33H74V31H83V33H74V35H70V38H69V55H67Z" />
			<path fill="#a47994" d="M73 40H75V38H78V40H80V38H83V40H85V44H83V46H81V48H77V46H75V44H73Z" />
			<path fill="#b7aeca" d="M73 51H85V53H73Z" />
			<Flower x={63} y={55} color={cream} />
			<Flower x={69} y={58} color={coral} />
			<Flower x={96} y={57} color={cream} />
			<path
				fill={cream}
				d="M79 11h2v4h3v2h-3v4h-2v-4h-3v-2h3zM64 19h1v5h-1zM62 21h5v1h-5zM93 8h1v5h-1zM91 10h5v1h-5z"
			/>
		</g>
	);
}

export function Garden({
	face,
	growth,
	reaction,
}: {
	face: Mood | "memorial";
	growth: Stage;
	reaction?: Action | undefined;
}) {
	const memorial = face === "memorial";
	const night = face === "sleeping";
	return (
		<svg aria-hidden="true" className={styles.garden} viewBox="0 0 160 78" shapeRendering="crispEdges">
			<path fill={memorial ? "#9c8fc9" : night ? "#414475" : "#8dddff"} d="M0 0h160v78H0Z" />
			<path fill={memorial ? "#ecb3c0" : night ? "#565589" : "#acebff"} d="M0 26h160v48H0Z" />
			<path fill={memorial ? "#ffdaab" : night ? "#75699d" : "#d0f6f4"} d="M0 37h160v38H0Z" />
			<g transform="translate(132 16)">
				<path
					fill={night ? cream : gold}
					stroke={night ? "#646095" : "#fff2b4"}
					strokeWidth="2"
					d="M-5 -9H5V-7H7V-5H9V5H7V7H5V9H-5V7H-7V5H-9V-5H-7V-7H-5Z"
				/>
				{night && <path fill="#414475" d="M-2 -11H11V4H3V2H0V-1H-2Z" />}
			</g>
			<g className={styles.clouds} fill={night ? "#9791bc" : "#fffef6"}>
				<path transform="translate(11 20)" d={cloud} />
				<path transform="translate(111 32) scale(.65)" d={cloud} />
				<path transform="translate(38 31) scale(.46)" d={cloud} />
			</g>
			<g fill={cream}>
				<path d="M51 8h1v5h-1zM49 10h5v1h-5zM103 18h1v5h-1zM101 20h5v1h-5zM146 29h2v2h-2zM8 32h2v2H8z" />
			</g>
			<g opacity={memorial ? 0.7 : night ? 0.56 : 1}>
				<path
					fill="#6ac4a4"
					d="M0 34H8V36H16V40H24V43H32V47H50V51H105V47H116V43H127V39H134V35H141V33H150V30H160V78H0Z"
				/>
				<path fill="#439c76" d="M0 42h8v-3h9v4h4v4h12v-3h12v3h7v4h53v-5h8v-3h10v4h12v-4h13v-4h12v30H0Z" />
				<path fill="#d0ef85" d="M0 54H22V52H46V50H113V52H140V54H160V78H0Z" />
				<path fill="#96d96e" d="M0 57H26V55H48V54H114V55H145V57H160V78H0Z" />
				<path fill="#6bc269" d="M0 66H17V70H33V73H59V76H110V73H128V70H150V65H160V78H0Z" />
				{[
					[7, 62],
					[23, 58],
					[34, 69],
					[52, 59],
					[62, 73],
					[94, 70],
					[116, 60],
					[125, 71],
					[142, 59],
					[149, 74],
				].map(([x, y]) => (
					<path key={x} transform={`translate(${x} ${y})`} d={tuft} fill="#4aab60" />
				))}
				<Flower x={12} y={49} color={cream} />
				<Flower x={22} y={64} color={coral} />
				<Flower x={41} y={53} color={cream} />
				<Flower x={132} y={55} color={coral} />
				<Flower x={145} y={62} color={cream} />
				<Flower x={153} y={50} color={cream} />
			</g>
			<path fill={night ? "#455977" : "#5fba64"} d="M58 61H64V59H96V61H102V64H95V66H65V64H58Z" />
			{memorial ? <Memorial /> : <Creature face={face} growth={growth} />}
			{night ? (
				<path
					className={styles.clouds}
					fill={cream}
					d="M95 26h5v2h-2v2h-1v1h3v2h-6v-2h1v-2h2v-1h-2zM103 14h8v2h-2v2h-2v2h-1v1h5v2h-8v-3h2v-2h2v-2h-4Z"
				/>
			) : (
				!memorial &&
				reaction && (
					<g className={styles.pop} transform="translate(101 32)" fill={coral} stroke={ink} strokeWidth="1">
						<path d="M0 0h4v2h2V0h4v2h2v4h-2v2H8v2H6v2H4v-2H2V8H0V6h-2V2h2Z" />
					</g>
				)
			)}
		</svg>
	);
}
