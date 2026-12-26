// npx electron scripts/make-icon.cjs [--no-sandbox]
//
// packaging/clockcfg.ico, the icon of clockcfg.exe, from packaging/clockcfg.svg. Only needed after
// a change of the picture.
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const dir = path.join(__dirname, '..', 'packaging');

/** An .ico file: a table, and the pictures as PNG. */
function icoOf(pictures) {
    const head = Buffer.alloc(6 + 16 * pictures.length);
    head.writeUInt16LE(1, 2);
    head.writeUInt16LE(pictures.length, 4);
    let offset = head.length;
    pictures.forEach(({ size, png }, i) => {
        const at = 6 + 16 * i;
        // 0 stands for 256
        head.writeUInt8(size % 256, at);
        head.writeUInt8(size % 256, at + 1);
        head.writeUInt16LE(1, at + 4);
        head.writeUInt16LE(32, at + 6);
        head.writeUInt32LE(png.length, at + 8);
        head.writeUInt32LE(offset, at + 12);
        offset += png.length;
    });
    return Buffer.concat([head, ...pictures.map((p) => p.png)]);
}

app.whenReady().then(async () => {
    const svg = fs.readFileSync(path.join(dir, 'clockcfg.svg')).toString('base64');
    const window = new BrowserWindow({ show: false });
    await window.loadURL('data:text/html,');
    const pictures = await window.webContents.executeJavaScript(`(async () => {
        const image = new Image();
        image.src = 'data:image/svg+xml;base64,${svg}';
        await image.decode();
        return ${JSON.stringify(SIZES)}.map((size) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = size;
            canvas.getContext('2d').drawImage(image, 0, 0, size, size);
            return { size, url: canvas.toDataURL('image/png') };
        });
    })()`);
    const file = path.join(dir, 'clockcfg.ico');
    fs.writeFileSync(
        file,
        icoOf(
            pictures.map(({ size, url }) => ({
                size,
                png: Buffer.from(url.split(',')[1], 'base64'),
            })),
        ),
    );
    console.log(file);
    app.exit();
});
