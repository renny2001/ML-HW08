(() => {
    "use strict";

    const config = window.FONT_DATA_CONFIG;
    const gallery = document.getElementById("gallery");
    const statusText = document.getElementById("statusText");
    const statusDetail = document.getElementById("statusDetail");
    const categorySelect = document.getElementById("categorySelect");
    const selectionCount = document.getElementById("selectionCount");
    
    let currentAnimations = [];
    let pairedByCategory = new Map();
    let roughGlyphsByLabel = new Map();
    let neatGlyphsByLabel = new Map();
    let isLoading = false;
    
    let currentPage = 1;
    const PAGE_SIZE = 100;
    
    const svgTextCache = new Map();
    
    // 建立分頁區域，放在字體展示區下方
    const paginationNav = document.createElement("nav");
    paginationNav.className = "pagination";
    paginationNav.setAttribute("aria-label", "字體分頁");
    gallery.insertAdjacentElement("afterend", paginationNav);

    function setStatus(message, detail = "") {
        statusText.textContent = message;
        statusDetail.textContent = detail;
    }

    function getRepositoryInfo() {
        let owner = config.owner;
        let repo = config.repo;
        if ((!owner || !repo) && location.hostname.endsWith(".github.io")) {
            owner ||= location.hostname.replace(/\.github\.io$/i, "");
            const firstPath = location.pathname.split("/").filter(Boolean)[0];
            repo ||= firstPath || `${owner}.github.io`;
        }
        if (!owner || !repo) {
            throw new Error("無法自動判斷 GitHub Repository。請確認網站已部署到 GitHub Pages；若在本機預覽，請在 config.js 填入 owner 與 repo。");
        }
        return { owner, repo };
    }

    function shuffle(items) {
        const result = [...items];
        for (let i = result.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [result[i], result[j]] = [result[j], result[i]];
        }
        return result;
    }

    function githubRawUrl(path) {
        const { owner, repo } = getRepositoryInfo();
        const encodedPath = path.split("/").map(encodeURIComponent).join("/");
        return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(config.branch)}/${encodedPath}`;
    }


    async function getRepositoryFiles() {
        const { owner, repo } = getRepositoryInfo();
        const branch = config.branch || "main";
    
        const apiUrl =
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
    
        console.log("開始搜尋 GitHub Repository：", apiUrl);
    
        try {
            // 最多等待 15 秒，避免畫面一直卡住
            const response = await fetch(apiUrl, {
                headers: {
                    "Accept": "application/vnd.github+json"
                },
                cache: "no-store",
                signal: AbortSignal.timeout(15000)
            });
    
            console.log("GitHub API HTTP 狀態：", response.status);
    
            if (!response.ok) {
                if (response.status === 404) {
                    throw new Error(
                        `找不到 Repository 或 branch：${owner}/${repo}/${branch}`
                    );
                }
    
                if (response.status === 403) {
                    throw new Error(
                        "GitHub API 請求受限（403），可能已達未登入 API 使用限制。"
                    );
                }
    
                throw new Error(`GitHub API 回應錯誤：HTTP ${response.status}`);
            }
    
            const data = await response.json();
    
            if (data.truncated) {
                throw new Error("GitHub 回傳的檔案清單不完整。");
            }
    
            const allFiles = (data.tree || [])
                .filter(item => item.type === "blob")
                .map(item => item.path);
            
            const paths = allFiles.filter(path =>
                path.toLowerCase().endsWith(".svg")
            );
            
            const fontFolder = (config.fontPath || "fonts").replace(/\/+$/, "");
            
            const fontPaths = allFiles.filter(path =>
                path.startsWith(fontFolder + "/") &&
                /\.(ttf|otf|woff2?)$/i.test(path)
            );
    
            console.log("GitHub 找到 SVG 數量：", paths.length);
            console.log("SVG 範例：", paths.slice(0, 10));
    
            if (paths.length === 0) {
                throw new Error(
                    "Repository 中找不到 SVG，請確認 font_dataset 資料夾位置。"
                );
            }
    
            return { paths, fontPaths };
    
        } catch (error) {
            if (error.name === "TimeoutError" || error.name === "AbortError") {
                throw new Error(
                    "連線 GitHub API 超過 15 秒仍未收到回應，請檢查網路或 GitHub API 是否可連線。"
                );
            }
    
            throw error;
        }
    }


    function buildPairs(paths) {
        const rootParts = config.datasetPath.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
        const byCategory = new Map();
        for (const path of paths) {
            const parts = path.split("/");
            if (parts.length !== rootParts.length + 3) continue;
            if (!rootParts.every((part, index) => parts[index] === part)) continue;
            const [category, style, filename] = parts.slice(rootParts.length);
            if (style !== config.neatFolder && style !== config.roughFolder) continue;
            if (!byCategory.has(category)) byCategory.set(category, { neat: new Map(), rough: new Map() });
            const files = byCategory.get(category);
            (style === config.neatFolder ? files.neat : files.rough).set(filename, path);
        }

        const result = new Map();
        roughGlyphsByLabel = new Map();
        neatGlyphsByLabel = new Map();
        for (const [category, files] of byCategory) {
            const pairs = [];

            // 展示原始句子只需要潦草 SVG，因此即使沒有對應工整字，也先收錄潦草字。
            for (const [filename, roughPath] of files.rough) {
                const label = filename.replace(/\.svg$/i, "");
                if (!roughGlyphsByLabel.has(label)) roughGlyphsByLabel.set(label, []);
                roughGlyphsByLabel.get(label).push({ category, path: roughPath });
            }

            for (const [filename, neatPath] of files.neat) {
            
                const label = filename.replace(/\.svg$/i, "");
                neatGlyphsByLabel.set(`${category}/${label}`, neatPath);
                const roughPath = files.rough.get(filename);
            
                if (!roughPath) continue;
            
                pairs.push({
                    label: label,
                    category: category,
                    source: neatPath,
                    target: roughPath
                });
            }
            if (pairs.length) result.set(category, pairs);
        }
        return result;
    }

    function populateCategorySelect() {
        const categories = [...pairedByCategory.keys()].sort((a, b) => a.localeCompare(b, "zh-Hant"));
        categorySelect.replaceChildren();
        if (!categories.length) {
            categorySelect.add(new Option("找不到有效的字體種類", ""));
            categorySelect.disabled = true;
            throw new Error("在 font_dataset 中找不到有效的工整／潦草 SVG 配對。請確認資料夾架構及檔名相同。");
        }
        for (const category of categories) {
            const count = pairedByCategory.get(category).length;
            categorySelect.add(new Option(`${category}（${count} 組配對）`, category));
        }
        categorySelect.disabled = false;
        selectionCount.textContent = `每頁顯示 100 個字，每行 8 個字`;
    }

    async function getSvgText(path) {
        if (!svgTextCache.has(path)) {
            const request = fetch(githubRawUrl(path), { cache: "force-cache" }).then(response => {
                if (!response.ok) throw new Error(`無法讀取 SVG：${path}（HTTP ${response.status}）`);
                return response.text();
            });
            svgTextCache.set(path, request);
        }
        return svgTextCache.get(path);
    }

    async function loadSvg(path) {
        const text = await getSvgText(path);
        const doc = new DOMParser().parseFromString(text, "image/svg+xml");
        if (doc.querySelector("parsererror") || doc.documentElement.tagName.toLowerCase() !== "svg") {
            throw new Error(`SVG 格式錯誤：${path}`);
        }
        return document.importNode(doc.documentElement, true);
    }

    const SVG_NS = "http://www.w3.org/2000/svg";
    const NORMALIZED_SIZE = 300;
    const NORMALIZED_PADDING = 30;

    function readViewBox(svg) {
        const values = (svg.getAttribute("viewBox") || "").trim().split(/[ ,]+/).map(Number);
        if (values.length === 4 && values.every(Number.isFinite) && values[2] > 0 && values[3] > 0) {
            return values;
        }
        const width = parseFloat(svg.getAttribute("width")) || 300;
        const height = parseFloat(svg.getAttribute("height")) || 300;
        return [0, 0, width, height];
    }

    function mountForMeasurement(svg) {
        const [, , vbWidth, vbHeight] = readViewBox(svg);
        svg.setAttribute("width", String(Math.max(300, vbWidth)));
        svg.setAttribute("height", String(Math.max(300, vbHeight)));
        svg.style.position = "fixed";
        svg.style.left = "-10000px";
        svg.style.top = "0";
        svg.style.width = `${Math.max(300, vbWidth)}px`;
        svg.style.height = `${Math.max(300, vbHeight)}px`;
        svg.style.visibility = "hidden";
        svg.style.pointerEvents = "none";
        document.body.append(svg);
    }

    function unmountAfterMeasurement(svg) {
        svg.remove();
        svg.style.removeProperty("position");
        svg.style.removeProperty("left");
        svg.style.removeProperty("top");
        svg.style.removeProperty("width");
        svg.style.removeProperty("height");
        svg.style.removeProperty("visibility");
        svg.style.removeProperty("pointer-events");
    }

    function normalizeSvgForDisplay(svg) {
        mountForMeasurement(svg);
        try {
            const box = svg.getBBox();
            if (box && box.width > 0 && box.height > 0) {
                const padX = Math.max(box.width * 0.06, 2);
                const padY = Math.max(box.height * 0.06, 2);
                svg.setAttribute("viewBox", [
                    box.x - padX, box.y - padY,
                    box.width + padX * 2, box.height + padY * 2
                ].join(" "));
            }
            svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
            svg.removeAttribute("width");
            svg.removeAttribute("height");
            svg.classList.add("phrase-glyph");
            return svg;
        } finally {
            unmountAfterMeasurement(svg);
        }
    }


    // 自動偵測並載入 Repository 中的字型
    async function initFontSelector(paths) {
        const select = document.getElementById("fontSelect");
    
        if (!select) return;
    
        const fontFiles = paths.filter(path =>
            /\.(ttf|otf|woff2?)$/i.test(path)
        );
    
        select.innerHTML = "";
    
        if (fontFiles.length === 0) {
            select.innerHTML = '<option value="">找不到字型</option>';
            return;
        }
    
        const loadedFonts = [];
    
        for (const path of fontFiles) {
            const fileName = path.split("/").pop();
            const fontName = fileName.replace(/\.[^.]+$/, "");
    
            try {
                const fontFace = new FontFace(
                    fontName,
                    `url("${githubRawUrl(path)}")`
                );
    
                await fontFace.load();
                document.fonts.add(fontFace);
    
                loadedFonts.push(fontName);
    
                console.log(`字型載入成功：${fontName}`);
            } catch (error) {
                console.error(`字型載入失敗：${fontName}`, error);
            }
        }
    
        select.innerHTML = "";
    
        loadedFonts.forEach(fontName => {
            const option = document.createElement("option");
            option.value = fontName;
            option.textContent = fontName;
            select.appendChild(option);
        });
    
        if (loadedFonts.length === 0) {
            select.innerHTML = '<option value="">沒有可用字型</option>';
            return;
        }
    
        // 預設選擇 Merge；如果不存在，就使用第一個字型
        const defaultFont = loadedFonts.includes("Merge")
            ? "Merge"
            : loadedFonts[0];
    
        select.value = defaultFont;
        applySelectedFont(defaultFont);
    
        // 使用者切換字型
        select.addEventListener("change", () => {
            applySelectedFont(select.value);
        });
    }
    
    
    // 套用選擇的字型
    function applySelectedFont(fontName) {
        document.querySelectorAll(
            ".expand, .poem-middle, .phrase-fallback"
        ).forEach(element => {
            element.style.fontFamily =
                `"${fontName}", sans-serif`;
        });
    
        console.log(`目前使用字型：${fontName}`);
    }

    function convertBasicShapeToPath(element) {
        const tag = element.tagName.toLowerCase();
        const n = name => parseFloat(element.getAttribute(name)) || 0;
        let d = "";
        if (tag === "line") {
            d = `M ${n("x1")} ${n("y1")} L ${n("x2")} ${n("y2")}`;
        } else if (tag === "polyline" || tag === "polygon") {
            const points = (element.getAttribute("points") || "").trim().split(/[ ,]+/).map(Number);
            if (points.length < 4 || points.length % 2) return null;
            d = points.reduce((acc, value, index) => acc + (index % 2 === 0 ? `${index === 0 ? "M" : " L"} ${value}` : ` ${value}`), "");
            if (tag === "polygon") d += " Z";
        } else if (tag === "rect") {
            const x=n("x"), y=n("y"), w=n("width"), h=n("height");
            if (!(w > 0 && h > 0)) return null;
            let rx=Math.max(0, n("rx")), ry=Math.max(0, n("ry"));
            if (!rx && ry) rx=ry;
            if (!ry && rx) ry=rx;
            rx=Math.min(rx,w/2); ry=Math.min(ry,h/2);
            d = rx && ry
                ? `M ${x+rx} ${y} H ${x+w-rx} A ${rx} ${ry} 0 0 1 ${x+w} ${y+ry} V ${y+h-ry} A ${rx} ${ry} 0 0 1 ${x+w-rx} ${y+h} H ${x+rx} A ${rx} ${ry} 0 0 1 ${x} ${y+h-ry} V ${y+ry} A ${rx} ${ry} 0 0 1 ${x+rx} ${y} Z`
                : `M ${x} ${y} H ${x+w} V ${y+h} H ${x} Z`;
        } else if (tag === "circle" || tag === "ellipse") {
            const cx=n("cx"), cy=n("cy");
            const rx=tag === "circle" ? n("r") : n("rx");
            const ry=tag === "circle" ? rx : n("ry");
            if (!(rx > 0 && ry > 0)) return null;
            d = `M ${cx-rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx+rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx-rx} ${cy} Z`;
        } else {
            return null;
        }
        const path = document.createElementNS(SVG_NS, "path");
        for (const attr of [...element.attributes]) {
            if (!["x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points"].includes(attr.name)) {
                path.setAttribute(attr.name, attr.value);
            }
        }
        path.setAttribute("d", d);
        element.replaceWith(path);
        return path;
    }

    function getMorphablePaths(svg) {
        const unsupported = [...svg.querySelectorAll("text, use, image, foreignObject")];
        if (unsupported.length) {
            throw new Error("SVG 含有文字、use、image 或 foreignObject 元素；請先將這些元素轉成路徑（Path）再使用變形動畫。");
        }
        const shapes = [...svg.querySelectorAll("line, polyline, polygon, rect, circle, ellipse")]
            .filter(shape => !shape.closest("defs, clipPath, mask, marker, pattern, symbol"));
        for (const shape of shapes) {
            if (!convertBasicShapeToPath(shape)) {
                throw new Error(`無法轉換 SVG 元素：${shape.tagName}`);
            }
        }
        return [...svg.querySelectorAll("path")]
            .filter(path => !path.closest("defs, clipPath, mask, marker, pattern, symbol"));
    }

    const STYLE_PROPERTIES = [
        "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap",
        "stroke-linejoin", "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset",
        "stroke-opacity", "opacity", "clip-rule", "vector-effect", "paint-order"
    ];

    function normalizeSvgForMorph(svg,enlarge = 1) {
        mountForMeasurement(svg);
        try {
            const paths = getMorphablePaths(svg);
            if (!paths.length) throw new Error("SVG 中找不到可變形的圖形路徑。");
            const rootScreenMatrix = svg.getScreenCTM();
            if (!rootScreenMatrix) throw new Error("瀏覽器無法計算 SVG 座標，請確認 SVG 有有效的 viewBox。");
            const rootInverse = rootScreenMatrix.inverse();
            const pathRecords = paths.map(path => {
                const length = path.getTotalLength();
                if (!Number.isFinite(length) || length <= 0) return null;
                const pathMatrix = rootInverse.multiply(path.getScreenCTM());
                const sampleCount = Math.max(48, Math.min(420, Math.ceil(length / 2.5)));
                const points = [];
                for (let i = 0; i <= sampleCount; i++) {
                    const point = path.getPointAtLength(length * i / sampleCount);
                    const mapped = new DOMPoint(point.x, point.y).matrixTransform(pathMatrix);
                    points.push({ x: mapped.x, y: mapped.y });
                }
                const computed = getComputedStyle(path);
                const styles = {};
                for (const property of STYLE_PROPERTIES) {
                    const value = computed.getPropertyValue(property);
                    if (value) styles[property] = value;
                }
                return { path, points, styles, closed: /[zZ]\s*$/.test(path.getAttribute("d") || "") };
            }).filter(Boolean);

            if (!pathRecords.length) throw new Error("SVG 路徑沒有可計算的筆畫長度。");

            const allPoints = pathRecords.flatMap(record => record.points);
            
            const minX = Math.min(...allPoints.map(point => point.x));
            const maxX = Math.max(...allPoints.map(point => point.x));
            const minY = Math.min(...allPoints.map(point => point.y));
            const maxY = Math.max(...allPoints.map(point => point.y));
            
            const boxWidth = Math.max(maxX - minX, 0.001);
            const boxHeight = Math.max(maxY - minY, 0.001);
            
            const availableSize = NORMALIZED_SIZE - NORMALIZED_PADDING * 2;
            
            const scale = availableSize / Math.max(boxWidth, boxHeight);
            
            const finalScale = scale * enlarge;

            function getMedian(values) {
                const sorted = [...values].sort((a, b) => a - b);
                const middle = Math.floor(sorted.length / 2);
            
                return sorted.length % 2 === 0
                    ? (sorted[middle - 1] + sorted[middle]) / 2
                    : sorted[middle];
            }
            
            const centerX = getMedian(allPoints.map(point => point.x));
            const centerY = getMedian(allPoints.map(point => point.y));
            
            const offsetX = NORMALIZED_SIZE / 2 - centerX * finalScale;
            const offsetY = NORMALIZED_SIZE / 2 - centerY * finalScale;

            const normalizedSvg = document.createElementNS(SVG_NS, "svg");
            normalizedSvg.setAttribute("viewBox", `0 0 ${NORMALIZED_SIZE} ${NORMALIZED_SIZE}`);
            normalizedSvg.setAttribute("preserveAspectRatio", "xMidYMid meet");
            normalizedSvg.setAttribute("xmlns", SVG_NS);
            normalizedSvg.classList.add("glyph-svg");

            function scaleStrokeMetric(value) {
                if (!value || value === "none" || value.includes("%")) return value;
                return value.replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/ig, number => String(Number(number) * finalScale));
            }

            for (const record of pathRecords) {
                const points = record.points.map(point => ({
                    x: point.x * finalScale + offsetX,
                    y: point.y * finalScale + offsetY
                }));
                const commands = [];
                let previous = null;
                const gapThreshold = Math.max(9, Math.hypot(boxWidth, boxHeight) / 45 * scale);
                for (const point of points) {
                    const separated = previous && Math.hypot(point.x - previous.x, point.y - previous.y) > gapThreshold;
                    commands.push(`${!previous || separated ? "M" : "L"} ${point.x.toFixed(3)} ${point.y.toFixed(3)}`);
                    previous = point;
                }
                if (record.closed && points.length > 2) commands.push("Z");
                const normalizedPath = document.createElementNS(SVG_NS, "path");
                normalizedPath.setAttribute("d", commands.join(" "));
                for (const [property, value] of Object.entries(record.styles)) {
                    const adjusted = ["stroke-width", "stroke-dasharray", "stroke-dashoffset"].includes(property)
                        ? scaleStrokeMetric(value)
                        : value;
                    normalizedPath.setAttribute(property, adjusted);
                }
                normalizedSvg.append(normalizedPath);
            }
            return normalizedSvg;
        } finally {
            unmountAfterMeasurement(svg);
        }
    }


    async function renderOriginalShowcase(category) {
        await document.fonts.load('48pt "Merge"');
    
        const lines = document.querySelectorAll(".phrase-line");
    
        for (const line of lines) {
            const phrase = line.dataset.phrase;
    
            if (!phrase) continue;
    
            line.innerHTML = "";
    
            for (const char of phrase) {
                // 空白直接保留
                if (char === " ") {
                    line.appendChild(document.createTextNode(" "));
                    continue;
                }
    
                // 找出工整與潦草 SVG
                const neatPath = neatGlyphsByLabel.get(
                    `${category}/${char}`
                );
    
                const roughEntry = roughGlyphsByLabel
                    .get(char)
                    ?.find(item => item.category === category);
    
                // 找不到字體就顯示原始文字
                if (!neatPath || !roughEntry) {
                    line.appendChild(document.createTextNode(char));
                    continue;
                }
    
                try {
                    // 讀取兩種 SVG
                    const [rawNeatSvg, rawRoughSvg] = await Promise.all([
                        loadSvg(neatPath),
                        loadSvg(roughEntry.path)
                    ]);
    
                    // 正規化 SVG
                    const neatSvgText = normalizeSvgForMorph(
                        rawNeatSvg, 1
                    );
    
                    const roughSvgText = normalizeSvgForMorph(
                        rawRoughSvg, 1.5
                    );
    
                    // 解析 SVG
                    const parser = new DOMParser();
    
                    const neatDoc = parser.parseFromString(
                        neatSvgText,
                        "image/svg+xml"
                    );
    
                    const roughDoc = parser.parseFromString(
                        roughSvgText,
                        "image/svg+xml"
                    );
    
                    const neatSvg = neatDoc.documentElement;
                    const roughSvg = roughDoc.documentElement;
    
                    const sourcePaths = [
                        ...neatSvg.querySelectorAll("path")
                    ];
    
                    const targetPaths = [
                        ...roughSvg.querySelectorAll("path")
                    ];
    
                    // 路徑數量不同時，退回原始文字
                    if (
                        sourcePaths.length === 0 ||
                        sourcePaths.length !== targetPaths.length
                    ) {
                        console.warn(`字體路徑數量不一致：${char}`);
                        line.appendChild(
                            document.createTextNode(char)
                        );
                        continue;
                    }
    
                    // 建立字體容器
                    const wrapper = document.createElement("span");
    
                    wrapper.style.display = "inline-block";
                    wrapper.style.width = "1em";
                    wrapper.style.height = "1em";
                    wrapper.style.verticalAlign = "-0.15em";
                    wrapper.style.overflow = "visible";
    
                    // 設定 SVG 大小
                    const svgElement = document.importNode(
                        neatSvg,
                        true
                    );
                    
                    svgElement.style.width = "100%";
                    svgElement.style.height = "100%";
                    svgElement.style.overflow = "visible";
                    
                    wrapper.appendChild(svgElement);
                    line.appendChild(wrapper);
                    
                    const animatedSourcePaths = [
                        ...svgElement.querySelectorAll("path")
                    ];
    
                    // 建立工整與潦草之間的動畫
                    const animations = animatedSourcePaths.map(
                        (sourcePath, index) => {
                    
                            const targetPath = targetPaths[index];
                    
                            return gsap.to(sourcePath, {
                                morphSVG: targetPath,
                                duration: 2,
                                ease: "expo.inOut",
                                repeat: -1,
                                yoyo: true
                            });
                        }
                    );
                    
                    currentAnimations.push(...animations);
    
                } catch (error) {
                    console.error(`字體動畫失敗：${char}`, error);
    
                    line.appendChild(
                        document.createTextNode(char)
                    );
                }
            }
        }
    }
    function createCard(pair, sourceSvg, targetSvg) {
        const sourcePaths = [...sourceSvg.querySelectorAll("path")];
        const targetPaths = [...targetSvg.querySelectorAll("path")];
        if (!sourcePaths.length || sourcePaths.length !== targetPaths.length) {
            throw new Error(`${pair.category}/${pair.label}.svg 正規化後的工整與潦草筆畫數量不一致（${sourcePaths.length} / ${targetPaths.length}），目前無法逐筆畫變形。`);
        }
        const card = document.createElement("figure");
        card.className = "svg-card";
        const caption = document.createElement("figcaption");
        caption.textContent = pair.label;
        sourceSvg.setAttribute("role", "img");
        sourceSvg.setAttribute("aria-label", `${pair.label}字體變形動畫`);
        sourceSvg.classList.add("glyph-svg");
        card.append(caption, sourceSvg);
        gallery.append(card);

        const animations = sourcePaths.map((sourcePath, index) => gsap.to(sourcePath, {
            morphSVG: targetPaths[index],
            duration: 2,
            ease: "expo.inOut",
            repeat: -1,
            yoyo: true
        }));
        currentAnimations.push(...animations);
    }
    
    function renderPagination(totalPages) {
        paginationNav.replaceChildren();
    
        function addPageButton(label, page, disabled = false, active = false) {
            const button = document.createElement("button");
    
            button.type = "button";
            button.className = "page-button";
            button.textContent = label;
            button.disabled = disabled;
    
            if (active) {
                button.classList.add("active");
                button.setAttribute("aria-current", "page");
            }
    
            button.addEventListener("click", () => {
                loadSelectedCategory(page);
            });
    
            paginationNav.append(button);
        }
    
        addPageButton("<<", 1, currentPage === 1);
    
        addPageButton("<", currentPage - 1, currentPage === 1);
    
        for (let page = 1; page <= totalPages; page++) {
            addPageButton(
                String(page),
                page,
                false,
                page === currentPage
            );
        }
    
        addPageButton(">", currentPage + 1, currentPage === totalPages);
    
        addPageButton(">>", totalPages, currentPage === totalPages);
    }

    
    async function loadSelectedCategory(page = currentPage) {
        if (isLoading) return;
    
        const category = categorySelect.value;
        if (!category) return;
    
        const allPairs = pairedByCategory.get(category) || [];
    
        const totalPages = Math.ceil(allPairs.length / PAGE_SIZE);
    
        if (totalPages === 0) {
            setStatus("找不到可顯示的字體。");
            paginationNav.replaceChildren();
            return;
        }
    
        currentPage = Math.max(1, Math.min(page, totalPages));
    
        const startIndex = (currentPage - 1) * PAGE_SIZE;
        const selected = allPairs.slice(
            startIndex,
            startIndex + PAGE_SIZE
        );
    
        isLoading = true;
        categorySelect.disabled = true;

        currentAnimations.forEach(animation => animation.kill());
        currentAnimations = [];
    

        gallery.replaceChildren();
    

        paginationNav.querySelectorAll("button").forEach(button => {
            button.disabled = true;
        });
    
        try {
            if (typeof MorphSVGPlugin === "undefined") {
                throw new Error(
                    "MorphSVGPlugin 載入失敗。請確認網路連線及 index.html 中的外掛網址。"
                );
            }
    
            try {
    		await renderOriginalShowcase(category);
	    } catch (error) {
    	    console.error("上方字體展示發生錯誤：", error);
    	    // 即使上方展示失敗，也繼續載入下方字體
            }
    
            setStatus(
                `正在載入「${category}」第 ${currentPage} / ${totalPages} 頁，共 ${selected.length} 個字…`
            );
    
            const failed = [];
    
            for (let i = 0; i < selected.length; i += 20) {
                const batch = selected.slice(i, i + 20);
    
                const results = await Promise.allSettled(
                    batch.map(async pair => {
                        const [rawSourceSvg, rawTargetSvg] = await Promise.all([
                            loadSvg(pair.source),
                            loadSvg(pair.target)
                        ]);
    
                        const sourceSvg = normalizeSvgForMorph(rawSourceSvg, 1);
                        const targetSvg = normalizeSvgForMorph(rawTargetSvg, 1.5);
    
                        createCard(pair, sourceSvg, targetSvg);
                    })
                );
    
                failed.push(
                    ...results.filter(result => result.status === "rejected")
                );
            }
    
            const successCount = selected.length - failed.length;
    
            setStatus(
                `完成：「${category}」第 ${currentPage} / ${totalPages} 頁，成功顯示 ${successCount} / ${selected.length} 個字`,
                failed.length
                    ? `${failed.length} 個字載入失敗，詳細原因請查看瀏覽器 Console。`
                    : `目前種類有 ${allPairs.length} 個配對字體，共 ${totalPages} 頁。`
            );
    
            failed.forEach(result => console.error(result.reason));
    
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
    
        } finally {
            isLoading = false;
            categorySelect.disabled = false;
    
            renderPagination(totalPages);
        }
    }
    async function initialize() {
        categorySelect.disabled = true;
        try {
            if (!config) throw new Error("找不到 config.js，請確認它位於 index.html 同一層目錄。");
            setStatus("正在搜尋同一個 GitHub Repository 的 font_dataset…");
        const { paths, fontPaths } = await getRepositoryFiles();
        
        await initFontSelector(fontPaths);
        
        pairedByCategory = buildPairs(paths);
            populateCategorySelect();
            setStatus(`找到 ${pairedByCategory.size} 種字體種類，正在載入展示內容…`);
            await loadSelectedCategory();
        } catch (error) {
            console.error(error);
            setStatus("載入失敗", error.message);
        }
    }
    
    categorySelect.addEventListener("change", () => {
        currentPage = 1;
        loadSelectedCategory(1);
    });
    
    
    initialize();
})();
