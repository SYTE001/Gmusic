use std::io::{self, Read, Seek, SeekFrom};

pub(crate) const BLOCK: u64 = 256 * 1024;

pub(crate) trait Fetch {
    fn fetch(&mut self, start: u64, end: u64) -> io::Result<Vec<u8>>;
}

pub(crate) struct Ranged<F> {
    fetcher: F,
    pub(crate) len: u64,
    pos: u64,
    base: u64,
    buffer: Vec<u8>,
}

impl<F> Ranged<F> {
    pub(crate) fn new(fetcher: F, len: u64) -> Self {
        Self {
            fetcher,
            len,
            pos: 0,
            base: 0,
            buffer: Vec::new(),
        }
    }
}

impl<F: Fetch> Read for Ranged<F> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() || self.pos >= self.len {
            return Ok(0);
        }
        if self.pos < self.base || self.pos - self.base >= self.buffer.len() as u64 {
            let count = BLOCK.min(self.len - self.pos);
            let bytes = self.fetcher.fetch(self.pos, self.pos + count - 1)?;
            if bytes.len() as u64 != count {
                return Err(io::Error::other("Incomplete cloud audio range"));
            }
            self.base = self.pos;
            self.buffer = bytes;
        }
        let start = (self.pos - self.base) as usize;
        let count = out.len().min(self.buffer.len() - start);
        out[..count].copy_from_slice(&self.buffer[start..start + count]);
        self.pos += count as u64;
        Ok(count)
    }
}

impl<F> Seek for Ranged<F> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        self.pos = match from {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::Current(n) => self.pos.checked_add_signed(n),
            SeekFrom::End(n) => self.len.checked_add_signed(n),
        }
        .ok_or(io::ErrorKind::InvalidInput)?;
        Ok(self.pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Fixture(Vec<(u64, u64)>);
    impl Fetch for Fixture {
        fn fetch(&mut self, start: u64, end: u64) -> io::Result<Vec<u8>> {
            self.0.push((start, end));
            Ok((start..=end).map(|v| v as u8).collect())
        }
    }
    #[test]
    fn reads_reuse_one_block_and_seek_to_tail() {
        let mut s = Ranged::new(Fixture::default(), BLOCK * 9 + 11);
        let mut bytes = [0; 3];
        s.read_exact(&mut bytes).unwrap();
        assert_eq!(bytes, [0, 1, 2]);
        s.seek(SeekFrom::Current(-2)).unwrap();
        s.read_exact(&mut bytes).unwrap();
        assert_eq!(bytes, [1, 2, 3]);
        s.seek(SeekFrom::End(-2)).unwrap();
        assert_eq!(s.read(&mut bytes).unwrap(), 2);
        assert_eq!(&bytes[..2], &[9, 10]);
        assert_eq!(s.read(&mut bytes).unwrap(), 0);
        assert_eq!(
            s.fetcher.0,
            [(0, BLOCK - 1), (9 * BLOCK + 9, 9 * BLOCK + 10)]
        );
    }
    #[test]
    fn negative_seek_does_not_change_the_cursor() {
        let mut s = Ranged::new(Fixture::default(), 4);
        assert!(s.seek(SeekFrom::Current(-1)).is_err());
        assert_eq!(s.stream_position().unwrap(), 0);
    }
    #[test]
    fn rejects_truncated_range_without_advancing() {
        struct Truncated;
        impl Fetch for Truncated {
            fn fetch(&mut self, _: u64, _: u64) -> io::Result<Vec<u8>> {
                Ok(vec![1])
            }
        }
        let mut s = Ranged::new(Truncated, 4);
        assert!(s.read(&mut [0; 4]).is_err());
        assert_eq!(s.stream_position().unwrap(), 0);
    }
}
