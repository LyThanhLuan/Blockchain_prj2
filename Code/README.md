# Lab 02 - Bitcoin Script trên Bitcoin Testnet

Dự án minh họa hai điều kiện chi tiêu chuẩn của Bitcoin Script:

- P2PKH: tạo khóa, địa chỉ, locking script; sau đó tạo, ký và phát giao dịch chi tiêu UTXO.
- P2SH 2-of-2 multisig: tạo hai khóa, redeem script, địa chỉ; sau đó ký bằng đủ hai khóa và phát giao dịch.

Chỉ sử dụng khóa và coin của Bitcoin Testnet. Không dùng các khóa sinh bởi dự án trên mainnet.

## Yêu cầu

- Node.js 18 trở lên.
- Kết nối Internet khi truy vấn hoặc broadcast qua mempool.space.
- Testnet BTC nếu muốn kiểm thử broadcast trên chuỗi công khai.

## Cài đặt và kiểm tra

Chạy các lệnh sau từ thư mục `Code`:

```text
npm ci
npm run check
npm test
npm audit
```

`npm test` chạy integration test offline bằng Mempool API giả lập cục bộ. Test này kiểm tra tạo ví, kiểm tra tính nhất quán của khóa/script, tạo UTXO giả lập, ký P2PKH, ký đủ hai chữ ký multisig, finalize giao dịch và nhánh broadcast. Nó không chứng minh giao dịch đã được mạng Bitcoin Testnet chấp nhận.

## Task 1 - P2PKH

Tạo ví mới trên Testnet3:

```text
node src/p2pkh/generate_p2pkh.js --force
```

Hoặc dùng Testnet4:

```text
node src/p2pkh/generate_p2pkh.js --testnet4 --force
```

Nạp testnet BTC vào địa chỉ được in ra, rồi chi tiêu toàn bộ UTXO trừ phí về chính địa chỉ đó:

```text
node src/p2pkh/spend_p2pkh.js --dry-run
```

Chi tiêu một số tiền cụ thể đến địa chỉ khác:

```text
node src/p2pkh/spend_p2pkh.js <destination_address> <amount_sats> --dry-run
```

Bỏ `--dry-run` sau khi đã kiểm tra địa chỉ, số tiền và phí để broadcast.

## Task 2 - P2SH multisig 2-of-2

Tạo ví multisig:

```text
node src/multisig/create_multisig.js --force
```

Nạp testnet BTC vào địa chỉ P2SH được in ra, rồi tạo giao dịch chi tiêu:

```text
node src/multisig/spend_multisig.js <destination_address> [amount_sats] --dry-run
```

Bỏ `--dry-run` để broadcast sau khi đã kiểm tra giao dịch.

## Dữ liệu và an toàn

Hai file `data/p2pkh_wallet.json` và `data/multisig_wallet.json` chứa private key/WIF. Chúng được `.gitignore` loại khỏi Git, nhưng vẫn phải được bảo vệ và không gửi công khai. Cờ `--force` ghi đè ví cũ; không dùng cờ này nếu ví cũ còn UTXO chưa chi tiêu.

Biến môi trường `MEMPOOL_API_BASE` có thể trỏ tới API tương thích khác để kiểm thử. Mặc định dự án dùng mempool.space cho Testnet3 hoặc Testnet4.
