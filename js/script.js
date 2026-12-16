(() => {
    "use strict";

    const config = window.FONT_DATA_CONFIG;
    const gallery = document.getElementById("gallery");
    const statusText = document.getElementById("statusText");
    const statusDetail = document.getElementById("statusDetail");
    const categorySelect = document.getElementById("categorySelect");
    const selectionCount = document.getElementById("selectionCount");

    if (!gallery || !statusText || !statusDetail || !categorySelect || !selectionCount) {
        console.error("字體展示初始化失敗：缺少必要的 HTML 元素。", {
            gallery, statusText, statusDetail, categorySelect, selectionCount
        });
        return;
    }

    let currentAnimations = [];
    let pairedByCategory = new Map();
    let roughGlyphsByLabel = new Map();
    let neatGlyphsByLabel = new Map();
    let isLoading = false;
    
    let currentPage = 1;
    const PAGE_SIZE = 100;
    const GRID_COLUMNS = 10;
    
    const svgTextCache = new Map();
    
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

    function githubRawUrl(path) {
        const { owner, repo } = getRepositoryInfo();
        const encodedPath = path.split("/").map(encodeURIComponent).join("/");
        const branch = config.branch || "main";
        return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`;
    }


    async function getRepositoryFiles() {
        const { owner, repo } = getRepositoryInfo();
        const branch = config.branch || "main";
    
        const apiUrl =
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
    
        console.log("開始搜尋 GitHub Repository：", apiUrl);
    
        try {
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
        if (!config.datasetPath || !config.neatFolder || !config.roughFolder) {
            throw new Error("config.js 缺少 datasetPath、neatFolder 或 roughFolder 設定。");
        }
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
        selectionCount.textContent = `每頁顯示 ${PAGE_SIZE} 個字，桌面每行 ${GRID_COLUMNS} 個字（小螢幕自動調整）`;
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
        const temporarySize = Math.max(300, vbWidth, vbHeight);

        // 保存原始屬性與 inline style，測量完畢後完整還原。
        svg.__measurementState = {
            width: svg.getAttribute("width"),
            height: svg.getAttribute("height"),
            style: svg.getAttribute("style")
        };

        svg.setAttribute("width", String(temporarySize));
        svg.setAttribute("height", String(temporarySize));
        svg.style.position = "fixed";
        svg.style.left = "-10000px";
        svg.style.top = "0";
        svg.style.width = `${temporarySize}px`;
        svg.style.height = `${temporarySize}px`;
        svg.style.visibility = "hidden";
        svg.style.pointerEvents = "non
