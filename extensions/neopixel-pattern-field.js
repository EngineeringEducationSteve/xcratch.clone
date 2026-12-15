import {decodePattern, defaultPattern, encodePattern, sizes} from './neopixel-pattern.js';

const palette = [
    ['Off', '#000000'], ['White', '#ffffff'], ['Red', '#ff3030'], ['Orange', '#ff9d00'],
    ['Yellow', '#ffed00'], ['Green', '#2cd66b'], ['Cyan', '#00d7d7'], ['Blue', '#348bff'],
    ['Purple', '#985bff'], ['Pink', '#ff55b9']
];

function element(parent, tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    parent.append(node);
    return node;
}

function button(parent, className, text) {
    const node = element(parent, 'button', className, text);
    node.type = 'button';
    return node;
}

function pixelColor(pixels, i) {
    const offset = i * 3;
    return `rgb(${pixels[offset]}, ${pixels[offset + 1]}, ${pixels[offset + 2]})`;
}

function buildEditor(parent, initial, save, close, fixedSize, title) {
    let {size, width, height, pixels} = initial;
    let color = palette[2][1];
    const panel = element(parent, 'div', 'neopixel-pattern');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', title);

    const header = element(panel, 'div', 'neopixel-pattern-bar');
    element(header, 'strong', '', title);
    const sizeLabel = element(header, 'label', 'neopixel-pattern-size', 'Grid size');
    const sizeSelect = element(sizeLabel, 'select');
    for (const [value, dimensions] of sizes) {
        element(sizeSelect, 'option', '', dimensions.join(' × ')).value = value;
    }
    sizeSelect.value = size;
    sizeLabel.hidden = Boolean(fixedSize);

    const colors = element(panel, 'div', 'neopixel-pattern-colors');
    colors.setAttribute('role', 'group');
    colors.setAttribute('aria-label', 'Paint color');
    const swatches = palette.map(([name, hex]) => {
        const swatch = button(colors, 'neopixel-pattern-swatch');
        swatch.style.backgroundColor = hex;
        swatch.title = name;
        swatch.setAttribute('aria-label', name);
        swatch.addEventListener('click', () => selectColor(hex));
        return swatch;
    });
    const custom = element(colors, 'input', 'neopixel-pattern-custom');
    custom.type = 'color';
    custom.title = 'Custom color';
    custom.setAttribute('aria-label', 'Custom color');
    custom.addEventListener('input', () => selectColor(custom.value));

    function selectColor(hex) {
        color = hex;
        custom.value = hex;
        swatches.forEach((swatch, i) => swatch.setAttribute('aria-pressed', String(hex === palette[i][1])));
    }

    const grid = element(panel, 'div', 'neopixel-pattern-grid');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', 'Pixel canvas');
    let cells = [];
    let activePixel = 0;

    function renderGrid() {
        grid.replaceChildren();
        grid.style.setProperty('--columns', width);
        activePixel = 0;
        cells = Array.from({length: width * height}, (_, i) => {
            const cell = button(grid, 'neopixel-pattern-pixel');
            const label = `Column ${i % width + 1}, row ${Math.floor(i / width) + 1}`;
            cell.title = label;
            cell.setAttribute('aria-label', label);
            cell.tabIndex = i === 0 ? 0 : -1;
            cell.style.backgroundColor = pixelColor(pixels, i);
            cell.addEventListener('focus', () => {
                cells[activePixel].tabIndex = -1;
                activePixel = i;
                cell.tabIndex = 0;
            });
            cell.addEventListener('click', () => {
                const packed = Number.parseInt(color.slice(1), 16);
                pixels.set([packed >>> 16, (packed >>> 8) & 255, packed & 255], 3 * i);
                cell.style.backgroundColor = color;
            });
            return cell;
        });
    }

    grid.addEventListener('keydown', event => {
        const x = activePixel % width;
        const y = Math.floor(activePixel / width);
        const offsets = {
            ArrowLeft: x > 0 ? -1 : 0,
            ArrowRight: x < width - 1 ? 1 : 0,
            ArrowUp: y > 0 ? -width : 0,
            ArrowDown: y < height - 1 ? width : 0
        };
        if (Object.hasOwn(offsets, event.key)) {
            event.preventDefault();
            cells[activePixel + offsets[event.key]].focus();
        }
    });

    sizeSelect.addEventListener('change', () => {
        const [newWidth, newHeight] = sizes.get(sizeSelect.value);
        const resized = new Uint8Array(newWidth * newHeight * 3);
        // Preserve the part of the drawing that still fits, in the top-left corner.
        const bytesPerRow = Math.min(width, newWidth) * 3;
        for (let row = 0; row < Math.min(height, newHeight); row++) {
            const start = row * width * 3;
            resized.set(pixels.subarray(start, start + bytesPerRow), row * newWidth * 3);
        }
        size = sizeSelect.value;
        width = newWidth;
        height = newHeight;
        pixels = resized;
        renderGrid();
    });

    const footer = element(panel, 'div', 'neopixel-pattern-bar');
    const clear = button(footer, 'neopixel-pattern-clear', 'Clear');
    clear.addEventListener('click', () => {
        pixels.fill(0);
        cells.forEach(cell => { cell.style.backgroundColor = '#000000'; });
    });
    button(footer, '', 'Cancel').addEventListener('click', close);
    button(footer, 'neopixel-pattern-done', 'Done').addEventListener('click', () => save(encodePattern(size, pixels)));
    panel.addEventListener('keydown', event => {
        event.stopPropagation();
        if (event.key === 'Escape') close();
    });

    selectColor(color);
    renderGrid();
    return fixedSize ? swatches[0] : sizeSelect;
}

export function createPatternField(Blockly, {fixedSize, title = 'NeoPixel pattern'} = {}) {
    const startingPattern = fixedSize ? encodePattern(fixedSize, new Uint8Array(sizes.get(fixedSize).reduce((a, b) => a * b) * 3)) : defaultPattern;
    const stylesheet = new URL('./neopixel-pattern.css', import.meta.url).href;
    if (!document.getElementById('neopixel-pattern-style')) {
        const link = element(document.head, 'link');
        link.id = 'neopixel-pattern-style';
        link.rel = 'stylesheet';
        link.href = stylesheet;
    }

    return class PatternField extends Blockly.Field {
        static fromJson() {
            return new PatternField(startingPattern);
        }

        setValue(value) {
            const pattern = decodePattern(value);
            if (pattern && (!fixedSize || pattern.size === fixedSize)) super.setValue(value);
        }

        init() {
            if (this.fieldGroup_) return;
            super.init();
            this.textElement_.style.display = 'none';
            this.thumbnail = Blockly.utils.createSvgElement('g', {'aria-label': 'Edit ' + title}, this.fieldGroup_);
            this.render_();
        }

        render_() {
            const {width, height, pixels} = decodePattern(this.getValue());
            const pitch = Math.min(6, 28 / height);
            const w = width * pitch;
            this.size_.width = w + 8;
            if (!this.thumbnail) return;
            const svg = Blockly.utils.createSvgElement;
            this.thumbnail.replaceChildren();
            this.thumbnail.setAttribute('transform', `translate(4, ${(this.size_.height - height * pitch) / 2})`);
            svg('rect', {x: -1, y: -1, width: w + 2, height: height * pitch + 2, rx: 2, fill: '#c3badf'}, this.thumbnail);
            for (let i = 0; i < width * height; i++) {
                svg('rect', {
                    x: (i % width) * pitch, y: Math.floor(i / width) * pitch,
                    width: pitch - 0.65, height: pitch - 0.65, fill: pixelColor(pixels, i)
                }, this.thumbnail);
            }
        }

        showEditor_() {
            const dropdown = Blockly.DropDownDiv;
            dropdown.hideWithoutAnimation();
            dropdown.clearContent();
            const focus = buildEditor(dropdown.getContentDiv(), decodePattern(this.getValue()), value => {
                this.setValue(value);
                dropdown.hideWithoutAnimation();
            }, () => dropdown.hideWithoutAnimation(), fixedSize, title);
            dropdown.setColour('#f9f7ff', '#b0a3d4');
            dropdown.setCategory(this.sourceBlock_.getCategory());
            dropdown.showPositionedByBlock(this, this.sourceBlock_);
            focus.focus({preventScroll: true});
        }

        dispose() {
            Blockly.DropDownDiv.hideIfOwner(this);
            super.dispose();
        }
    };
}
