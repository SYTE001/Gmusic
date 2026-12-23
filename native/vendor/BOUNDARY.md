i-slint-renderer-femtovg is the crates.io 1.19.1 source with licenses retained.
The only renderer edits are in images.rs, opengl.rs and itemrenderer.rs. The application registers
a unique Slint image as a paint boundary. On encountering this exact buffer, flush
OpenGL commands and invoke the window's pass in place of drawing the image.
Keep the marker outside layers, opacity groups and clips. Clear it on GL teardown.
Other images and backends follow the upstream path.
