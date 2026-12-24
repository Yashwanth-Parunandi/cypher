// MAIN BLOCKCHAIN FILE 
// WHEN IT'S DEPLOYED, THE FILE IS
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;


contract CertVault {
    struct Certificate {
        string recipientName;
        string courseName;
        string ipfsHash;
        uint256 issuedOn;
        address issuer;
        uint256 revokedAt;
    }

    struct AcademicDetails {
        string college;
        string department;
        string universityOrderNumber;
        string universityOrderDate;
        string pdfIpfsHash;
    }

    struct BatchRecord {
        bytes32 merkleRoot;
        string batchIpfsCid;
        uint256 count;
        uint256 issuedOn;
        address issuer;
    }

    address public owner;
    mapping(address => bool) public isAdmin;

    mapping(bytes32 => Certificate) public certificates;
    mapping(bytes32 => AcademicDetails) public academicDetails;
    mapping(bytes32 => bool) public isValidIPFS;
    mapping(bytes32 => bool) public isDuplicateKeyIssued;
    bytes32[] public certificateIds;

    mapping(bytes32 => BatchRecord) public batchRecords;
    mapping(bytes32 => bool) public isBatchRootIssued;
    bytes32[] public batchRoots;

    event CertificateIssued(string ipfsHash, string recipientName, string courseName, uint256 issuedOn, address indexed issuer);
    event AcademicCertificateIssued(
        bytes32 indexed certificateId,
        string ipfsHash,
        string pdfIpfsHash,
        string college,
        string department,
        string universityOrderNumber,
        string universityOrderDate,
        address indexed issuer
    );
    event BatchIssued(
        bytes32 indexed merkleRoot,
        string batchIpfsCid,
        uint256 count,
        uint256 issuedOn,
        address indexed issuer
    );
    event CertificateRevoked(string ipfsHash, uint256 revokedAt, address indexed revokedBy);
    event AdminAdded(address indexed account);
    event AdminRemoved(address indexed account);

    function _hasPrefix(bytes memory data, bytes memory prefix) internal pure returns (bool) {
        if (data.length < prefix.length) {
            return false;
        }

        for (uint256 i = 0; i < prefix.length; i++) {
            if (data[i] != prefix[i]) {
                return false;
            }
        }

        return true;
    }

    function _slice(bytes memory data, uint256 start) internal pure returns (string memory) {
        require(start <= data.length, "Invalid slice");

        bytes memory result = new bytes(data.length - start);
        for (uint256 i = 0; i < result.length; i++) {
            result[i] = data[i + start];
        }

        return string(result);
    }

    function _normalizeIPFSHash(string memory input) internal pure returns (string memory) {
        bytes memory data = bytes(input);

        if (_hasPrefix(data, bytes("ipfs://"))) {
            return _slice(data, 7);
        }

        if (_hasPrefix(data, bytes("/ipfs/"))) {
            return _slice(data, 6);
        }

        if (_hasPrefix(data, bytes("https://gateway.pinata.cloud/ipfs/"))) {
            return _slice(data, 34);
        }

        if (_hasPrefix(data, bytes("https://ipfs.io/ipfs/"))) {
            return _slice(data, 21);
        }

        return input;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "Only owner");
        _;
    }

    modifier onlyAdmin() {
        require(isAdmin[msg.sender], "Not authorized");
        _;
    }

    constructor() {
        owner = msg.sender;
        isAdmin[msg.sender] = true;
        emit AdminAdded(msg.sender);
    }

    function addAdmin(address _account) external onlyOwner {
        require(_account != address(0), "Invalid address");
        require(!isAdmin[_account], "Already admin");
        isAdmin[_account] = true;
        emit AdminAdded(_account);
    }

    function removeAdmin(address _account) external onlyOwner {
        require(isAdmin[_account], "Not admin");
        isAdmin[_account] = false;
        emit AdminRemoved(_account);
    }

    function _storeCertificate(
        string memory _recipientName,
        string memory _courseName,
        string memory _ipfsHash,
        string memory _universityOrderNumber
    ) internal returns (bytes32 key, string memory normalizedHash) {
        require(bytes(_recipientName).length > 0, "Invalid recipient");
        require(bytes(_courseName).length > 0, "Invalid course");
        require(bytes(_ipfsHash).length > 0, "Invalid IPFS hash");
        normalizedHash = _normalizeIPFSHash(_ipfsHash);
        key = keccak256(abi.encodePacked(normalizedHash));
        require(certificates[key].issuedOn == 0, "Certificate already issued");

        bytes32 dupKey = keccak256(abi.encodePacked(_recipientName, _courseName, _universityOrderNumber));
        require(!isDuplicateKeyIssued[dupKey], "Duplicate certificate for recipient/course/order");
        isDuplicateKeyIssued[dupKey] = true;

        certificates[key] = Certificate({
            recipientName: _recipientName,
            courseName: _courseName,
            ipfsHash: normalizedHash,
            issuedOn: block.timestamp,
            issuer: msg.sender,
            revokedAt: 0
        });
        isValidIPFS[key] = true;
        certificateIds.push(key);

        emit CertificateIssued(normalizedHash, _recipientName, _courseName, block.timestamp, msg.sender);
    }

    function issueCertificate(
        string memory _recipientName,
        string memory _courseName,
        string memory _ipfsHash
    ) external onlyAdmin {
        _storeCertificate(_recipientName, _courseName, _ipfsHash, "");
    }

    function issueAcademicCertificate(
        string memory _recipientName,
        string memory _courseName,
        string memory _ipfsHash,
        string memory _college,
        string memory _department,
        string memory _universityOrderNumber,
        string memory _universityOrderDate,
        string memory _pdfIpfsHash
    ) external onlyAdmin returns (bytes32) {
        (bytes32 key, string memory normalizedHash) = _storeCertificate(
            _recipientName,
            _courseName,
            _ipfsHash,
            _universityOrderNumber
        );
        string memory normalizedPdfHash = bytes(_pdfIpfsHash).length > 0 ? _normalizeIPFSHash(_pdfIpfsHash) : "";

        academicDetails[key] = AcademicDetails({
            college: _college,
            department: _department,
            universityOrderNumber: _universityOrderNumber,
            universityOrderDate: _universityOrderDate,
            pdfIpfsHash: normalizedPdfHash
        });

        emit AcademicCertificateIssued(
            key,
            normalizedHash,
            normalizedPdfHash,
            _college,
            _department,
            _universityOrderNumber,
            _universityOrderDate,
            msg.sender
        );

        return key;
    }

    function revokeCertificate(string memory _ipfsHash) external {
        string memory normalizedHash = _normalizeIPFSHash(_ipfsHash);
        bytes32 key = keccak256(abi.encodePacked(normalizedHash));
        require(isValidIPFS[key], "Not issued or already revoked");
        Certificate storage cert = certificates[key];
        require(msg.sender == cert.issuer || isAdmin[msg.sender], "Not issuer/admin");

        isValidIPFS[key] = false;
        cert.revokedAt = block.timestamp;

        emit CertificateRevoked(normalizedHash, cert.revokedAt, msg.sender);
    }

    function validateCertificate(string memory _ipfsHash) public view returns (bool) {
        string memory normalizedHash = _normalizeIPFSHash(_ipfsHash);
        bytes32 key = keccak256(abi.encodePacked(normalizedHash));
        return isValidIPFS[key];
    }

    function getCertificate(string memory _ipfsHash) public view returns (Certificate memory) {
        require(bytes(_ipfsHash).length > 0, "Invalid IPFS hash");
        string memory normalizedHash = _normalizeIPFSHash(_ipfsHash);
        bytes32 key = keccak256(abi.encodePacked(normalizedHash));
        require(certificates[key].issuedOn != 0, "Certificate does not exist");
        return certificates[key];
    }

    function getAcademicDetails(string memory _ipfsHash) public view returns (AcademicDetails memory) {
        require(bytes(_ipfsHash).length > 0, "Invalid IPFS hash");
        string memory normalizedHash = _normalizeIPFSHash(_ipfsHash);
        bytes32 key = keccak256(abi.encodePacked(normalizedHash));
        require(certificates[key].issuedOn != 0, "Certificate does not exist");
        return academicDetails[key];
    }

    function getCertificateById(bytes32 _certificateId)
        public
        view
        returns (Certificate memory, AcademicDetails memory, bool)
    {
        require(certificates[_certificateId].issuedOn != 0, "Certificate does not exist");
        return (certificates[_certificateId], academicDetails[_certificateId], isValidIPFS[_certificateId]);
    }

    function getCertificateCount() public view returns (uint256) {
        return certificateIds.length;
    }

    function isCertificateDuplicate(
        string memory _recipientName,
        string memory _courseName,
        string memory _universityOrderNumber
    ) public view returns (bool) {
        bytes32 dupKey = keccak256(abi.encodePacked(_recipientName, _courseName, _universityOrderNumber));
        return isDuplicateKeyIssued[dupKey];
    }

    function issueBatchMerkleRoot(
        bytes32 _merkleRoot,
        string calldata _batchIpfsCid,
        uint256 _count
    ) external onlyAdmin {
        require(_merkleRoot != bytes32(0), "Invalid Merkle root");
        require(_count > 0, "Batch count must be positive");
        require(!isBatchRootIssued[_merkleRoot], "Batch root already issued");

        string memory normalizedCid = bytes(_batchIpfsCid).length > 0 ? _normalizeIPFSHash(_batchIpfsCid) : "";
        isBatchRootIssued[_merkleRoot] = true;
        batchRecords[_merkleRoot] = BatchRecord({
            merkleRoot: _merkleRoot,
            batchIpfsCid: normalizedCid,
            count: _count,
            issuedOn: block.timestamp,
            issuer: msg.sender
        });
        batchRoots.push(_merkleRoot);

        emit BatchIssued(_merkleRoot, normalizedCid, _count, block.timestamp, msg.sender);
    }

    function verifyBatchProof(
        bytes32 _merkleRoot,
        string memory _ipfsHash,
        bytes32[] calldata _proof
    ) public view returns (bool) {
        if (!isBatchRootIssued[_merkleRoot]) {
            return false;
        }
        string memory normalizedHash = _normalizeIPFSHash(_ipfsHash);
        bytes32 computed = keccak256(abi.encodePacked(normalizedHash));

        for (uint256 i = 0; i < _proof.length; i++) {
            bytes32 sibling = _proof[i];
            if (computed <= sibling) {
                computed = keccak256(abi.encodePacked(computed, sibling));
            } else {
                computed = keccak256(abi.encodePacked(sibling, computed));
            }
        }

        return computed == _merkleRoot;
    }

    function getBatchCount() public view returns (uint256) {
        return batchRoots.length;
    }
}
