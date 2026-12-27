// 拍摄要求里的示意图和取景框。人物是手画的，不是任何真实员工。
import { SvgXml } from "react-native-svg";

interface Look {
  skin: string;
  hair: string;
  top: string;
  hairPath: string;
}

const SHORT_HAIR: Look = {
  skin: "#F0C9A4",
  hair: "#5B3A22",
  top: "#2F6DB5",
  hairPath: "M101 128C94 70 130 62 156 66C190 62 208 88 199 128C196 108 186 98 172 96C150 102 122 98 112 104C105 110 103 118 101 128Z",
};
const BOB_HAIR: Look = {
  skin: "#F2D0A9",
  hair: "#1D1A1C",
  top: "#B8405E",
  hairPath: "M99 142C92 78 122 70 150 71C178 70 208 78 201 142C198 122 196 110 192 106L108 106C104 112 102 124 99 142Z",
};
const SUNGLASSES =
  '<path fill="#15181D" d="M119 122H137Q146 122 146 131V138Q146 147 137 147H119Q110 147 110 138V131Q110 122 119 122ZM163 122H181Q190 122 190 131V138Q190 147 181 147H163Q154 147 154 138V131Q154 122 163 122ZM144 127H156V131H144Z"/>';

const person = ({ skin, hair, top, hairPath }: Look) => `
  <path d="M126 176H174V224Q150 262 126 224Z" fill="${skin}"/>
  <path d="M34 400C34 290 52 248 122 218Q150 244 178 218C248 248 266 290 266 400Z" fill="${top}"/>
  <path d="M122 218Q150 250 178 218L186 222Q150 264 114 222Z" fill="#000" fill-opacity="0.16"/>
  <path d="M102 124C102 84 198 84 198 124C198 172 176 196 150 196C124 196 102 172 102 124Z" fill="${skin}"/>
  <path d="${hairPath}" fill="${hair}"/>
  <path d="M118 120Q128 114 138 119M162 119Q172 114 182 120" stroke="${hair}" stroke-width="4" stroke-linecap="round" fill="none"/>
  <circle cx="129" cy="134" r="5" fill="#241C1A"/><circle cx="171" cy="134" r="5" fill="#241C1A"/>
  <path d="M150 138Q145 152 152 153" stroke="#000" stroke-opacity="0.25" stroke-width="3" fill="none" stroke-linecap="round"/>
  <path d="M133 167Q150 182 167 167" stroke="#9A3B34" stroke-width="4" fill="none" stroke-linecap="round"/>`;

const scene = (background: string, content: string) =>
  `<svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid slice"><rect width="300" height="400" fill="${background}"/>${content}</svg>`;

export const EXAMPLES = {
  good: scene("#DCE6EC", person(SHORT_HAIR)),
  faceCovered: scene("#DCE6EC", person(SHORT_HAIR) + SUNGLASSES),
  tooFar: scene("#DCE6EC", `<g transform="translate(99 264) scale(0.34)">${person(SHORT_HAIR)}</g>`),
  twoPeople: scene(
    "#E3EAF0",
    `<g transform="translate(-32 112) scale(0.72)">${person(SHORT_HAIR)}</g><g transform="translate(116 112) scale(0.72)">${person(BOB_HAIR)}</g>`,
  ),
  notAPerson: scene(
    "#FFE9A8",
    '<path d="M80 130L100 60L140 110ZM220 130L200 60L160 110Z" fill="#F79009"/><circle cx="150" cy="180" r="86" fill="#FDB022"/><circle cx="120" cy="170" r="10" fill="#101828"/><circle cx="180" cy="170" r="10" fill="#101828"/><path d="M130 212Q150 232 170 212" stroke="#101828" stroke-width="7" fill="none"/>',
  ),
} as const;

export function Example({ name }: { name: keyof typeof EXAMPLES }) {
  return <SvgXml xml={EXAMPLES[name]} width="100%" height="100%" />;
}

const OUTLINE =
  "M150 58C112 58 92 90 92 132C92 168 106 190 124 204C124 214 118 218 108 222C46 246 26 292 26 400L274 400C274 292 254 246 192 222C182 218 176 214 176 204C194 190 208 168 208 132C208 90 188 58 150 58Z";
const VIEWFINDER = `<svg viewBox="0 0 300 400"><path d="M0 0H300V400H0Z${OUTLINE}" fill="#0B0F17" fill-opacity="0.5" fill-rule="evenodd"/><path d="${OUTLINE}" fill="none" stroke="#fff" stroke-width="2.5" stroke-dasharray="9 6"/></svg>`;

/** 盖在相机画面上的半身轮廓：框外压暗，框是虚线。 */
export function Viewfinder() {
  return <SvgXml xml={VIEWFINDER} width="100%" height="100%" />;
}
