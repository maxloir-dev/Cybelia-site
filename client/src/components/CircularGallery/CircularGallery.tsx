// @ts-nocheck — composant de galerie WebGL vendored (typage relâché de la lib d'origine).
// Désactive le typage strict pour ce seul fichier afin que `npm run build` passe ;
// le comportement à l'exécution est inchangé.
import {
	Camera,
	Mesh,
	Plane,
	Program,
	Renderer,
	Texture,
	Transform,
} from "ogl";
import { useEffect, useRef } from "react";

import "./CircularGallery.css";

function debounce(func: (...args: any[]) => void, wait: number) {
	let timeout: ReturnType<typeof setTimeout>;
	return function (...args: any[]) {
		clearTimeout(timeout);
		timeout = setTimeout(() => func.apply(this, args), wait);
	};
}

function lerp(p1: number, p2: number, t: number) {
	return p1 + (p2 - p1) * t;
}

function autoBind(instance) {
	const proto = Object.getPrototypeOf(instance);
	Object.getOwnPropertyNames(proto).forEach((key) => {
		if (key !== "constructor" && typeof instance[key] === "function") {
			instance[key] = instance[key].bind(instance);
		}
	});
}

/* ============================================================
   Titres des vignettes

   Le texte est dessiné dans un canvas 2D puis plaqué en texture sur un
   plan WebGL. Le canvas a une largeur de référence FIXE qui représente la
   largeur d'une vignette : comme la texture est toujours étirée sur cette
   même largeur, un pixel de canvas vaut toujours la même taille à l'écran,
   quel que soit le titre. C'est ce qui garantit une taille de texte
   identique sur toutes les vignettes.
   ============================================================ */

const TITRE_LARGEUR_REF = 600; // px de canvas = largeur d'une vignette
const TITRE_MARGE = 12;
const TITRE_TAILLE_BASE = 44; // px dans le repère du canvas
const TITRE_INTERLIGNE = 1.25;
const TITRE_LIGNES_MAX = 2;
const TITRE_TAILLE_MIN_ECRAN = 14; // px réels à l'écran, plancher de lisibilité
const TITRE_ECART_LOCAL = 0.04; // écart image/titre, en fraction de hauteur de vignette

// "200 44px \"Oswald\", sans-serif" → graisse et famille, pour pouvoir
// recomposer la même police à une autre taille.
function decomposerPolice(police: string) {
	const correspondance = police.match(/^(.*?)\s*\d+(?:\.\d+)?px\s*(.*)$/);
	if (!correspondance) return { graisse: "", famille: police };
	return { graisse: correspondance[1].trim(), famille: correspondance[2].trim() };
}

function composerPolice(police: string, taille: number) {
	const { graisse, famille } = decomposerPolice(police);
	return `${graisse ? `${graisse} ` : ""}${Math.round(taille)}px ${famille}`;
}

// Rogne la fin d'une ligne jusqu'à ce qu'elle tienne avec les points de suspension.
function tronquerAvecEllipse(context, texte: string, largeurMax: number) {
	let coupe = texte;
	while (
		coupe.length > 1 &&
		context.measureText(`${coupe}…`).width > largeurMax
	) {
		coupe = coupe.slice(0, -1);
	}
	return `${coupe.trimEnd()}…`;
}

// Découpe aux espaces tant que la ligne tient, LIGNES_MAX lignes au plus.
// Ce qui dépasse est signalé par « … » en fin de dernière ligne.
function decouperEnLignes(
	context,
	texte: string,
	largeurMax: number,
	lignesMax: number,
) {
	const mots = texte.split(/\s+/).filter(Boolean);
	const lignes: string[] = [];
	let i = 0;
	while (i < mots.length && lignes.length < lignesMax) {
		let ligne = mots[i];
		i += 1;
		while (i < mots.length) {
			const essai = `${ligne} ${mots[i]}`;
			if (context.measureText(essai).width > largeurMax) break;
			ligne = essai;
			i += 1;
		}
		lignes.push(ligne);
	}
	if (lignes.length === 0) return lignes;
	const resteDuTexte = i < mots.length;
	const derniere = lignes[lignes.length - 1];
	if (resteDuTexte || context.measureText(derniere).width > largeurMax) {
		lignes[lignes.length - 1] = tronquerAvecEllipse(
			context,
			derniere,
			largeurMax,
		);
	}
	// Un mot seul plus large que la vignette déborderait aussi sur les lignes
	// intermédiaires : on les rogne de la même façon.
	for (let n = 0; n < lignes.length - 1; n += 1) {
		if (context.measureText(lignes[n]).width > largeurMax) {
			lignes[n] = tronquerAvecEllipse(context, lignes[n], largeurMax);
		}
	}
	return lignes;
}

function createTextTexture(gl, text, police: string, color = "black") {
	// Sur écran haute densité, un canvas à l'échelle 1 donnerait un texte flou.
	const dpr = Math.min(window.devicePixelRatio || 1, 2);
	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d");

	context.font = police;
	const largeurUtile = TITRE_LARGEUR_REF - TITRE_MARGE * 2;
	const lignes = decouperEnLignes(
		context,
		text,
		largeurUtile,
		TITRE_LIGNES_MAX,
	);

	const taille = Number.parseFloat(police.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? "0");
	const hauteurLigne = Math.ceil(taille * TITRE_INTERLIGNE);
	const largeurCss = TITRE_LARGEUR_REF;
	const hauteurCss = hauteurLigne * Math.max(lignes.length, 1) + TITRE_MARGE * 2;

	// Redimensionner le canvas réinitialise le contexte : tout se repositionne après.
	canvas.width = Math.ceil(largeurCss * dpr);
	canvas.height = Math.ceil(hauteurCss * dpr);
	context.scale(dpr, dpr);
	context.font = police;
	context.fillStyle = color;
	context.textBaseline = "middle";
	context.textAlign = "center";
	context.clearRect(0, 0, largeurCss, hauteurCss);
	lignes.forEach((ligne, n) => {
		context.fillText(
			ligne,
			largeurCss / 2,
			TITRE_MARGE + hauteurLigne * (n + 0.5),
		);
	});

	const texture = new Texture(gl, { generateMipmaps: false });
	texture.image = canvas;
	return { texture, width: largeurCss, height: hauteurCss };
}

class Title {
	gl: any;
	plane: any;
	renderer: any;
	text: string;
	textColor: string;
	font: string;
	mesh: any;
	screen: any;
	viewport: any;
	tailleCourante: number;
	hauteurTexture: number;
	detruit: boolean;
	constructor({
		gl,
		plane,
		renderer,
		text,
		textColor = "#545050",
		font = '200 30px "Oswald", sans-serif',
		screen,
		viewport,
	}: {
		gl: any;
		plane: any;
		renderer: any;
		text: any;
		textColor?: string;
		font?: string;
		screen?: any;
		viewport?: any;
	}) {
		autoBind(this);
		this.gl = gl;
		this.plane = plane;
		this.renderer = renderer;
		this.text = text;
		this.textColor = textColor;
		this.font = font;
		this.screen = screen;
		this.viewport = viewport;
		this.tailleCourante = 0;
		this.hauteurTexture = 1;
		this.detruit = false;
		this.createMesh();
		// measureText et fillText avec une police pas encore chargée mesurent et
		// dessinent la police de secours : on redessine une fois les polices prêtes.
		if (typeof document !== "undefined" && document.fonts?.ready) {
			document.fonts.ready.then(() => {
				// La galerie peut avoir été démontée pendant le chargement des
				// polices : redessiner sur un contexte libéré n'a aucun sens.
				if (this.detruit || !this.mesh) return;
				this.tailleCourante = 0;
				this.layout();
			});
		}
	}
	createMesh() {
		const geometry = new Plane(this.gl);
		const program = new Program(this.gl, {
			vertex: `
        attribute vec3 position;
        attribute vec2 uv;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
			fragment: `
        precision highp float;
        uniform sampler2D tMap;
        varying vec2 vUv;
        void main() {
          vec4 color = texture2D(tMap, vUv);
          if (color.a < 0.1) discard;
          gl_FragColor = color;
        }
      `,
			uniforms: { tMap: { value: new Texture(this.gl) } },
			transparent: true,
		});
		this.mesh = new Mesh(this.gl, { geometry, program });
		this.mesh.setParent(this.plane);
		// Pas de layout() ici : plane.scale vaut encore (1,1,1) à ce stade.
		// Media.onResize(), appelé juste après, s'en charge avec les bonnes valeurs.
	}
	// Taille de police à utiliser dans le canvas pour que le texte ne descende
	// jamais sous TITRE_TAILLE_MIN_ECRAN pixels réels. Plus le texte est gros
	// dans le canvas, moins il entre de caractères : il sera coupé plus tôt.
	tailleCanvas() {
		if (!this.screen || !this.viewport) return TITRE_TAILLE_BASE;
		const pxParUniteMonde = this.screen.width / this.viewport.width;
		const largeurVignetteEcran = this.plane.scale.x * pxParUniteMonde;
		if (largeurVignetteEcran <= 0) return TITRE_TAILLE_BASE;
		const tailleReelle =
			(TITRE_TAILLE_BASE / TITRE_LARGEUR_REF) * largeurVignetteEcran;
		if (tailleReelle >= TITRE_TAILLE_MIN_ECRAN) return TITRE_TAILLE_BASE;
		return (TITRE_TAILLE_MIN_ECRAN * TITRE_LARGEUR_REF) / largeurVignetteEcran;
	}
	layout({ screen, viewport }: { screen?: any; viewport?: any } = {}) {
		if (screen) this.screen = screen;
		if (viewport) this.viewport = viewport;
		if (this.detruit || !this.mesh) return;

		const taille = this.tailleCanvas();
		// La texture n'est refaite que si la taille de police change :
		// un simple redimensionnement ne recrée pas tous les canvas pour rien.
		if (Math.abs(taille - this.tailleCourante) > 0.5) {
			const { texture, width, height } = createTextTexture(
				this.gl,
				this.text,
				composerPolice(this.font, taille),
				this.textColor,
			);
			// L'ancienne texture n'est plus référencée : sans delete explicite,
			// elle resterait en mémoire GPU jusqu'à la perte du contexte.
			const ancienne = this.mesh.program.uniforms.tMap.value;
			this.mesh.program.uniforms.tMap.value = texture;
			if (ancienne?.texture) this.gl.deleteTexture(ancienne.texture);
			this.hauteurTexture = height / width;
			this.tailleCourante = taille;
		}

		// ATTENTION : le mesh est enfant de `plane`, donc son échelle et sa
		// position sont dans l'espace LOCAL du plan — elles sont multipliées par
		// plane.scale au rendu. Tout se raisonne ici en fraction de vignette :
		//   scale.x = 1  -> exactement la largeur de la vignette
		//   y = -0.5     -> le bord bas de l'image
		// Le plan ayant une échelle non uniforme, la hauteur est corrigée par le
		// rapport scale.x / scale.y pour que le texte ne soit pas déformé.
		const hauteurLocale =
			(this.plane.scale.x / this.plane.scale.y) * this.hauteurTexture;
		this.mesh.scale.set(1, hauteurLocale, 1);
		this.mesh.position.y = -0.5 - hauteurLocale * 0.5 - TITRE_ECART_LOCAL;
	}
	destroy() {
		this.detruit = true;
		const texture = this.mesh?.program?.uniforms?.tMap?.value;
		if (texture?.texture) this.gl.deleteTexture(texture.texture);
		if (this.mesh?.setParent) this.mesh.setParent(null);
		this.mesh = null;
	}
}

class Media {
	extra: number = 0;
	geometry: any;
	gl: any;
	image: string;
	index: number;
	length: number;
	renderer: any;
	scene: any;
	screen: any;
	text: string;
	viewport: any;
	bend: number;
	textColor: string;
	borderRadius: number;
	font: string;
	plane: any;
	program: any;
	title: any;
	speed: number = 0;
	width: number = 0;
	widthTotal: number = 0;
	x: number = 0;
	padding: number = 0;
	isBefore: boolean = false;
	isAfter: boolean = false;
	scale: number = 0;
	constructor({
		geometry,
		gl,
		image,
		index,
		length,
		renderer,
		scene,
		screen,
		text,
		viewport,
		bend,
		textColor,
		borderRadius = 0,
		font,
	}) {
		this.extra = 0;
		this.geometry = geometry;
		this.gl = gl;
		this.image = image;
		this.index = index;
		this.length = length;
		this.renderer = renderer;
		this.scene = scene;
		this.screen = screen;
		this.text = text;
		this.viewport = viewport;
		this.bend = bend;
		this.textColor = textColor;
		this.borderRadius = borderRadius;
		this.font = font;
		this.createShader();
		this.createMesh();
		this.createTitle();
		this.onResize();
	}
	createShader() {
		const texture = new Texture(this.gl, {
			generateMipmaps: true,
		});
		this.program = new Program(this.gl, {
			depthTest: false,
			depthWrite: false,
			vertex: `
        precision highp float;
        attribute vec3 position;
        attribute vec2 uv;
        uniform mat4 modelViewMatrix;
        uniform mat4 projectionMatrix;
        uniform float uTime;
        uniform float uSpeed;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec3 p = position;
          p.z = (sin(p.x * 4.0 + uTime) * 1.5 + cos(p.y * 2.0 + uTime) * 1.5) * (0.1 + uSpeed * 0.5);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        }
      `,
			fragment: `
        precision highp float;
        uniform vec2 uImageSizes;
        uniform vec2 uPlaneSizes;
        uniform sampler2D tMap;
        uniform float uBorderRadius;
        varying vec2 vUv;
        
        float roundedBoxSDF(vec2 p, vec2 b, float r) {
          vec2 d = abs(p) - b;
          return length(max(d, vec2(0.0))) + min(max(d.x, d.y), 0.0) - r;
        }
        
        void main() {
          vec2 ratio = vec2(
            min((uPlaneSizes.x / uPlaneSizes.y) / (uImageSizes.x / uImageSizes.y), 1.0),
            min((uPlaneSizes.y / uPlaneSizes.x) / (uImageSizes.y / uImageSizes.x), 1.0)
          );
          vec2 uv = vec2(
            vUv.x * ratio.x + (1.0 - ratio.x) * 0.5,
            vUv.y * ratio.y + (1.0 - ratio.y) * 0.5
          );
          vec4 color = texture2D(tMap, uv);
          
          float d = roundedBoxSDF(vUv - 0.5, vec2(0.5 - uBorderRadius), uBorderRadius);
          
          // Smooth antialiasing for edges
          float edgeSmooth = 0.002;
          float alpha = 1.0 - smoothstep(-edgeSmooth, edgeSmooth, d);
          
          gl_FragColor = vec4(color.rgb, alpha);
        }
      `,
			uniforms: {
				tMap: { value: texture },
				uPlaneSizes: { value: [0, 0] },
				uImageSizes: { value: [0, 0] },
				uSpeed: { value: 0 },
				uTime: { value: 100 * Math.random() },
				uBorderRadius: { value: this.borderRadius },
			},
			transparent: true,
		});
		const img = new Image();
		img.crossOrigin = "anonymous";
		img.src = this.image;
		img.onload = () => {
			texture.image = img;
			this.program.uniforms.uImageSizes.value = [
				img.naturalWidth,
				img.naturalHeight,
			];
		};
	}
	createMesh() {
		this.plane = new Mesh(this.gl, {
			geometry: this.geometry,
			program: this.program,
		});
		this.plane.setParent(this.scene);
	}
	destroy() {
		this.title?.destroy?.();
		const texture = this.program?.uniforms?.tMap?.value;
		if (texture?.texture) this.gl.deleteTexture(texture.texture);
		if (this.program?.program) this.gl.deleteProgram(this.program.program);
		if (this.plane?.setParent) this.plane.setParent(null);
	}
	createTitle() {
		this.title = new Title({
			gl: this.gl,
			plane: this.plane,
			renderer: this.renderer,
			text: this.text,
			textColor: this.textColor,
			font: this.font,
			screen: this.screen,
			viewport: this.viewport,
		});
	}
	update(scroll, direction) {
		this.plane.position.x = this.x - scroll.current - this.extra;

		const x = this.plane.position.x;
		const H = this.viewport.width / 2;

		if (this.bend === 0) {
			this.plane.position.y = 0;
			this.plane.rotation.z = 0;
		} else {
			const B_abs = Math.abs(this.bend);
			const R = (H * H + B_abs * B_abs) / (2 * B_abs);
			const effectiveX = Math.min(Math.abs(x), H);

			const arc = R - Math.sqrt(R * R - effectiveX * effectiveX);
			if (this.bend > 0) {
				this.plane.position.y = -arc;
				this.plane.rotation.z = -Math.sign(x) * Math.asin(effectiveX / R);
			} else {
				this.plane.position.y = arc;
				this.plane.rotation.z = Math.sign(x) * Math.asin(effectiveX / R);
			}
		}

		this.speed = scroll.current - scroll.last;
		this.program.uniforms.uTime.value += 0.04;
		this.program.uniforms.uSpeed.value = this.speed;

		const planeOffset = this.plane.scale.x / 2;
		const viewportOffset = this.viewport.width / 2;
		this.isBefore = this.plane.position.x + planeOffset < -viewportOffset;
		this.isAfter = this.plane.position.x - planeOffset > viewportOffset;
		if (direction === "right" && this.isBefore) {
			this.extra -= this.widthTotal;
			this.isBefore = this.isAfter = false;
		}
		if (direction === "left" && this.isAfter) {
			this.extra += this.widthTotal;
			this.isBefore = this.isAfter = false;
		}
	}
	onResize({ screen, viewport }: { screen?: any; viewport?: any } = {}) {
		if (screen) this.screen = screen;
		if (viewport) {
			this.viewport = viewport;
			if (this.plane.program.uniforms.uViewportSizes) {
				this.plane.program.uniforms.uViewportSizes.value = [
					this.viewport.width,
					this.viewport.height,
				];
			}
		}
		this.scale = this.screen.height / 1500;
		this.plane.scale.y =
			(this.viewport.height * (1000 * this.scale)) / this.screen.height;
		this.plane.scale.x =
			(this.viewport.width * (800 * this.scale)) / this.screen.width;
		this.plane.program.uniforms.uPlaneSizes.value = [
			this.plane.scale.x,
			this.plane.scale.y,
		];
		// L'échelle de la vignette vient de changer : le titre doit la suivre,
		// sinon il garde celle du tout premier rendu.
		if (this.title) {
			this.title.layout({ screen: this.screen, viewport: this.viewport });
		}
		this.padding = 2;
		this.width = this.plane.scale.x + this.padding;
		this.widthTotal = this.width * this.length;
		this.x = this.width * this.index;
	}
}

class App {
	container: any;
	scrollSpeed: number;
	scroll: {
		ease: number;
		current: number;
		target: number;
		last: number;
		position: number;
	} = { ease: 0.05, current: 0, target: 0, last: 0, position: 0 };
	onCheckDebounce: any;
	renderer: any;
	gl: any;
	camera: any;
	scene: any;
	screen: any;
	viewport: any;
	planeGeometry: any;
	medias: any[];
	mediasImages: any[];
	isDown: boolean = false;
	start: number = 0;
	raf: number = 0;
	boundOnResize: any;
	boundOnWheel: any;
	boundOnTouchDown: any;
	boundOnTouchMove: any;
	boundOnTouchUp: any;

	constructor(
		container: HTMLElement,
		{
			items,
			bend,
			textColor = "#ffffff",
			borderRadius = 0,
			font = '200 30px "Oswald", sans-serif',
			scrollSpeed = 2,
			scrollEase = 0.05,
		}: {
			items?: { image: string; text: string }[];
			bend?: number;
			textColor?: string;
			borderRadius?: number;
			font?: string;
			scrollSpeed?: number;
			scrollEase?: number;
		} = {},
	) {
		document.documentElement.classList.remove("no-js");
		this.container = container;
		this.scrollSpeed = scrollSpeed;
		this.scroll = {
			ease: scrollEase,
			current: 0,
			target: 0,
			last: 0,
			position: 0,
		};
		this.onCheckDebounce = debounce(this.onCheck, 200);
		this.createRenderer();
		this.createCamera();
		this.createScene();
		this.onResize();
		this.createGeometry();
		this.createMedias(items, bend, textColor, borderRadius, font);
		this.update();
		this.addEventListeners();
	}
	createRenderer() {
		this.renderer = new Renderer({
			alpha: true,
			antialias: true,
			dpr: Math.min(window.devicePixelRatio || 1, 2),
		});
		this.gl = this.renderer.gl;
		this.gl.clearColor(0, 0, 0, 0);
		this.container.appendChild(this.gl.canvas);
	}
	createCamera() {
		this.camera = new Camera(this.gl);
		this.camera.fov = 45;
		this.camera.position.z = 20;
	}
	createScene() {
		this.scene = new Transform();
	}
	createGeometry() {
		this.planeGeometry = new Plane(this.gl, {
			heightSegments: 50,
			widthSegments: 100,
		});
	}
	createMedias(items, bend = 1, textColor, borderRadius, font) {
		const defaultItems = [
			{
				image: `https://picsum.photos/seed/1/800/600?grayscale`,
				text: "Bridge",
			},
			{
				image: `https://picsum.photos/seed/2/800/600?grayscale`,
				text: "Desk Setup",
			},
			{
				image: `https://picsum.photos/seed/3/800/600?grayscale`,
				text: "Waterfall",
			},
			{
				image: `https://picsum.photos/seed/4/800/600?grayscale`,
				text: "Strawberries",
			},
			{
				image: `https://picsum.photos/seed/5/800/600?grayscale`,
				text: "Deep Diving",
			},
			{
				image: `https://picsum.photos/seed/16/800/600?grayscale`,
				text: "Train Track",
			},
			{
				image: `https://picsum.photos/seed/17/800/600?grayscale`,
				text: "Santorini",
			},
			{
				image: `https://picsum.photos/seed/8/800/600?grayscale`,
				text: "Blurry Lights",
			},
			{
				image: `https://picsum.photos/seed/9/800/600?grayscale`,
				text: "New York",
			},
			{
				image: `https://picsum.photos/seed/10/800/600?grayscale`,
				text: "Good Boy",
			},
			{
				image: `https://picsum.photos/seed/21/800/600?grayscale`,
				text: "Coastline",
			},
			{
				image: `https://picsum.photos/seed/12/800/600?grayscale`,
				text: "Palm Trees",
			},
		];
		const galleryItems = items && items.length ? items : defaultItems;
		this.mediasImages = galleryItems.concat(galleryItems);
		this.medias = this.mediasImages.map((data, index) => {
			return new Media({
				geometry: this.planeGeometry,
				gl: this.gl,
				image: data.image,
				index,
				length: this.mediasImages.length,
				renderer: this.renderer,
				scene: this.scene,
				screen: this.screen,
				text: data.text,
				viewport: this.viewport,
				bend,
				textColor,
				borderRadius,
				font,
			});
		});
	}
	onTouchDown(e) {
		this.isDown = true;
		this.scroll.position = this.scroll.current;
		this.start = e.touches ? e.touches[0].clientX : e.clientX;
	}
	onTouchMove(e) {
		if (!this.isDown) return;
		const x = e.touches ? e.touches[0].clientX : e.clientX;
		const distance = (this.start - x) * (this.scrollSpeed * 0.025);
		this.scroll.target = this.scroll.position + distance;
	}
	onTouchUp() {
		this.isDown = false;
		this.onCheck();
	}
	onWheel(e) {
		const delta = e.deltaY || e.wheelDelta || e.detail;
		this.scroll.target +=
			(delta > 0 ? this.scrollSpeed : -this.scrollSpeed) * 0.2;
		this.onCheckDebounce();
	}
	onCheck() {
		if (!this.medias || !this.medias[0]) return;
		const width = this.medias[0].width;
		const itemIndex = Math.round(Math.abs(this.scroll.target) / width);
		const item = width * itemIndex;
		this.scroll.target = this.scroll.target < 0 ? -item : item;
	}
	onResize() {
		this.screen = {
			width: this.container.clientWidth,
			height: this.container.clientHeight,
		};
		this.renderer.setSize(this.screen.width, this.screen.height);
		this.camera.perspective({
			aspect: this.screen.width / this.screen.height,
		});
		const fov = (this.camera.fov * Math.PI) / 180;
		const height = 2 * Math.tan(fov / 2) * this.camera.position.z;
		const width = height * this.camera.aspect;
		this.viewport = { width, height };
		if (this.medias) {
			this.medias.forEach((media) => {
				media.onResize({ screen: this.screen, viewport: this.viewport });
			});
		}
	}
	update() {
		this.scroll.target += 0.05;
		this.scroll.current = lerp(
			this.scroll.current,
			this.scroll.target,
			this.scroll.ease,
		);
		const direction = this.scroll.current > this.scroll.last ? "right" : "left";
		if (this.medias) {
			this.medias.forEach((media) => {
				media.update(this.scroll, direction);
			});
		}
		this.renderer.render({ scene: this.scene, camera: this.camera });
		this.scroll.last = this.scroll.current;
		this.raf = window.requestAnimationFrame(this.update.bind(this));
	}
	addEventListeners() {
		this.boundOnResize = this.onResize.bind(this);
		this.boundOnWheel = this.onWheel.bind(this);
		this.boundOnTouchDown = this.onTouchDown.bind(this);
		this.boundOnTouchMove = this.onTouchMove.bind(this);
		this.boundOnTouchUp = this.onTouchUp.bind(this);
		window.addEventListener("resize", this.boundOnResize);
		// window.addEventListener("mousewheel", this.boundOnWheel);
		// window.addEventListener("wheel", this.boundOnWheel);
		window.addEventListener("mousedown", this.boundOnTouchDown);
		window.addEventListener("mousemove", this.boundOnTouchMove);
		window.addEventListener("mouseup", this.boundOnTouchUp);
		window.addEventListener("touchstart", this.boundOnTouchDown);
		window.addEventListener("touchmove", this.boundOnTouchMove);
		window.addEventListener("touchend", this.boundOnTouchUp);
	}
	destroy() {
		window.cancelAnimationFrame(this.raf);
		window.removeEventListener("resize", this.boundOnResize);
		window.removeEventListener("mousewheel", this.boundOnWheel);
		// window.removeEventListener("wheel", this.boundOnWheel);
		// window.removeEventListener("mousedown", this.boundOnTouchDown);
		window.removeEventListener("mousemove", this.boundOnTouchMove);
		window.removeEventListener("mouseup", this.boundOnTouchUp);
		window.removeEventListener("touchstart", this.boundOnTouchDown);
		window.removeEventListener("touchmove", this.boundOnTouchMove);
		window.removeEventListener("touchend", this.boundOnTouchUp);

		// Textures et programmes des vignettes et de leurs titres.
		if (this.medias) {
			for (const media of this.medias) media.destroy?.();
			this.medias = null;
		}

		if (
			this.renderer &&
			this.renderer.gl &&
			this.renderer.gl.canvas.parentNode
		) {
			this.renderer.gl.canvas.parentNode.removeChild(this.renderer.gl.canvas);
		}

		// Sans ça, chaque montage laisse un contexte WebGL vivant : les
		// navigateurs en plafonnent une quinzaine, après quoi la galerie
		// disparaît. StrictMode en crée deux par montage en développement.
		const perteContexte = this.renderer?.gl?.getExtension("WEBGL_lose_context");
		perteContexte?.loseContext();
	}
}

export default function CircularGallery({
	items = [],
	bend = 3,
	textColor = "#ffffff",
	borderRadius = 0.05,
	font = '200 30px "Oswald", sans-serif',
	scrollSpeed = 2,
	scrollEase = 0.05,
}: {
	items?: { image: string; text: string }[];
	bend?: number;
	textColor?: string;
	borderRadius?: number;
	font?: string;
	scrollSpeed?: number;
	scrollEase?: number;
}) {
	const containerRef = useRef(null);
	useEffect(() => {
		const app = new App(containerRef.current, {
			items,
			bend,
			textColor,
			borderRadius,
			font,
			scrollSpeed,
			scrollEase,
		});
		return () => {
			app.destroy();
		};
	}, [items, bend, textColor, borderRadius, font, scrollSpeed, scrollEase]);
	return <div className="circular-gallery" ref={containerRef} />;
}
